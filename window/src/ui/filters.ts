// The ship and plane filters (docs/ARCHITECTURE.md, "Ship filters" and "Plane
// filters"): the Filter button under the Ships switch and the one under the
// Planes switch, the one panel with its two sides (Ships: Flag, Type,
// Registered in, AIS class; Planes: Airline, Type, Country, Kind, Altitude),
// and the lines over the map while a filter is set ("Filtered: 1,204 of
// 18,900 ships", with Clear; the same for planes). The rules are in
// filterlogic.ts and planefilterlogic.ts; the map side (fleet.ts) does the
// judging and the counting.
//
// A tick takes effect on the map at once ("ship-filter:set" or
// "plane-filter:set"); the setting is saved half a second after the last tick,
// and at once for Clear. The panel stands over the map and does not close on
// a click on the map: the user pans and watches the dots change. Every word in
// it is put in as plain text.
//
// The rows of a choice keep their order while they are on show, and are
// changed in place when the counts change (about once a second): a row never
// jumps away under the pointer. A value that arrives meanwhile joins the end.

import { api } from "../api";
import { bus, type Events } from "../bus";
import {
  allows, canUnfold, CHOICES, cleanFilter, cleanTypeTree, coverageWords, findMatches, knownCount, listedValues,
  noteWords, nothingFoundWords, SAVE_AFTER_MS, shipTree, summaryWords, treeRows, treeShapeKey, valueRows, writeRule,
} from "../filterlogic";
import type { Choice, Counted, FactValue, Tick, TreeGroup, ValueRow } from "../filterlogic";
import {
  cleanAirlineNames, cleanFamilies, cleanPlaneFilter, familyTree, PLANE_CHOICES, PLANE_LIST_AT_MOST, planeCoverageWords,
  planeKnownCount, planeListedValues, planeNoteWords, planeNothingFoundWords, planeSummaryWords, planeValueRows,
} from "../planefilterlogic";
import type { PlaneChoice } from "../planefilterlogic";
import type { FilterRule, PlaneFamily, Settings, ShipTypeGroup } from "../protocol";
import { count } from "./format";
import { byId, el, watch } from "./kit";
import { slidePanel } from "./slide";
import { setTip } from "./tooltip";

let closePanel: () => boolean = () => false;
let togglePanel: (byKeyboard: boolean) => void = () => { /* not ready yet */ };
let openPanel: (byKeyboard: boolean) => void = () => { /* not ready yet */ };

/** Esc: closes the filter panel if it is open (either side). True if it was. */
export function closeShipFilter(): boolean {
  return closePanel();
}

/** F: opens or closes the filter panel (on the side last shown whose layer is on). */
export function toggleShipFilter(): void {
  togglePanel(true);
}

/**
 * Opens the filter panel on its Ships side (only while Ships is on); never
 * closes it. The Settings panel hands over to it this way. Opening it closes
 * Settings: the panel says so on the bus ("ship-filter:panel"), and Settings obeys.
 */
export function openShipFilter(byKeyboard = false): void {
  openPanel(byKeyboard);
}

type SideId = "ships" | "planes";
type AnyFilter = Record<string, FilterRule<FactValue>>;
type ShipCounts = Events["ship-filter:counts"];
type PlaneCounts = Events["plane-filter:counts"];
type FleetCounts = Events["fleet:counts"];

/** One row on show: its element, its box, its count, and what it stands for. */
interface Row {
  li: HTMLLIElement;
  input: HTMLInputElement;
  count: HTMLElement;
  name: string;
  /** A value of a flat choice; the values of a type group or detailed row (then `values`). */
  value: FactValue;
  values: readonly FactValue[] | null;
}

/**
 * One side of the panel: its choices and words, how its counts and rows are
 * made, its own button, tabs and line over the map, and what the user chose.
 */
interface Side {
  readonly id: SideId;
  readonly choices: readonly string[];
  readonly findable: (choice: string) => boolean;
  readonly most: number;
  readonly words: {
    title: string; intro: string; close: string; list: string; openTip: string; offTip: string;
  };
  readonly clean: (raw: unknown) => AnyFilter;
  readonly fromSettings: (settings: Settings) => unknown;
  readonly emit: (filter: AnyFilter) => void;
  readonly save: (filter: AnyFilter, onLeave: boolean) => void;
  readonly counts: () => (ShipCounts | PlaneCounts) | undefined;
  readonly counted: (choice: string) => Counted;
  readonly tree: (counted: Counted, rule: FilterRule<FactValue> | undefined) => readonly TreeGroup[];
  readonly flatRows: (choice: string, counted: Counted, rule: FilterRule<FactValue> | undefined) => ValueRow[];
  readonly listed: (choice: string, counted: Counted, rule: FilterRule<FactValue> | undefined,
    tree: readonly TreeGroup[]) => FactValue[];
  readonly coverage: (choice: string, counted: Counted, held: number) => string;
  readonly findWords: (choice: string) => string;
  readonly nothingWords: (choice: string, text: string) => string;
  readonly summary: (shown: number, held: number, filtering: boolean) => string;
  readonly note: (shown: number, held: number) => string;
  readonly fleetShown: (counts: FleetCounts | undefined) => number;
  readonly fleetHeld: (counts: FleetCounts | undefined) => number;
  readonly button: HTMLButtonElement;
  readonly buttonText: HTMLElement;
  readonly tablist: HTMLElement;
  readonly tabs: HTMLButtonElement[];
  readonly sideTab: HTMLButtonElement;
  readonly noteBox: HTMLElement;
  readonly noteOpen: HTMLButtonElement;
  readonly noteText: HTMLElement;
  readonly noteClear: HTMLButtonElement;
  filter: AnyFilter;
  tab: string;
  readonly finds: Map<string, string>;
  /** The type groups whose detailed rows are on show. */
  readonly expanded: Set<string>;
  saveTimer: number;
  started: boolean;
}

function setTick(input: HTMLInputElement, tick: Tick): void {
  // A mixed box is left unticked: a click ticks the whole group.
  const checked = tick === "on", mixed = tick === "mixed";
  if (input.checked !== checked) input.checked = checked;
  if (input.indeterminate !== mixed) input.indeterminate = mixed;
  input.setAttribute("aria-checked", mixed ? "mixed" : String(checked));
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** The filter with one choice's rule put in (or taken out, with undefined). */
function withRule(filter: AnyFilter, choice: string, rule: FilterRule<FactValue> | undefined): AnyFilter {
  const next: AnyFilter = { ...filter };
  if (rule) next[choice] = rule;
  else delete next[choice];
  return next;
}

const isFilteringAny = (filter: AnyFilter): boolean => Object.keys(filter).length > 0;

export function initFilters(): void {
  const panel = byId("ship-filter");
  const heading = panel.querySelector<HTMLElement>("header h2")!;
  const intro = panel.querySelector<HTMLElement>("header p")!;
  const closer = byId<HTMLButtonElement>("ship-filter-close");
  const body = byId("ship-filter-body");
  const find = byId<HTMLInputElement>("ship-filter-find");
  const all = byId<HTMLButtonElement>("ship-filter-all");
  const none = byId<HTMLButtonElement>("ship-filter-none");
  const coverage = byId("ship-filter-coverage");
  const list = byId<HTMLUListElement>("ship-filter-list");
  const nothing = byId("ship-filter-nothing");
  const summary = byId("ship-filter-summary");
  const clear = byId<HTMLButtonElement>("ship-filter-clear");
  const sideList = byId("filter-sides");
  const alerts = byId("alerts");
  const mapArea = byId("map");

  // ---------------------------------------------------------------- the two sides

  let shipTreeFrom: unknown = Symbol("none");
  let shipTypeGroups: readonly ShipTypeGroup[] = [];
  let shipTreeMade: readonly TreeGroup[] = [];
  /** The ships' type tree of the state, checked, made again only when the state brings another. */
  const shipTypes = (): readonly ShipTypeGroup[] => {
    const raw = bus.latest("state")?.ship_types;
    if (raw !== shipTreeFrom) {
      shipTreeFrom = raw;
      shipTypeGroups = cleanTypeTree(raw);
      shipTreeMade = shipTree(shipTypeGroups);
    }
    return shipTypeGroups;
  };
  let familiesFrom: unknown = Symbol("none");
  let families: readonly PlaneFamily[] = [];
  let namesFrom: unknown = Symbol("none");
  let names: ReadonlyMap<string, string> = new Map();

  const airlineNames = (): ReadonlyMap<string, string> => {
    const raw = bus.latest("state")?.plane_airlines;
    if (raw !== namesFrom) {
      namesFrom = raw;
      names = cleanAirlineNames(raw);
    }
    return names;
  };

  function sideParts(prefix: string, sideTab: string) {
    const tablist = byId(`${prefix}-tabs`);
    return {
      button: byId<HTMLButtonElement>(`${prefix}-open`),
      buttonText: byId(`${prefix}-open-text`),
      tablist,
      tabs: [...tablist.querySelectorAll<HTMLButtonElement>('button[role="tab"]')],
      sideTab: byId<HTMLButtonElement>(sideTab),
      noteBox: byId(`${prefix}-note`),
      noteOpen: byId<HTMLButtonElement>(`${prefix}-note-open`),
      noteText: byId(`${prefix}-note-text`),
      noteClear: byId<HTMLButtonElement>(`${prefix}-note-clear`),
    };
  }

  const shipCounted = (choice: string): Counted => {
    const counts = bus.latest("ship-filter:counts");
    if (!counts) return [];
    if (choice === "flag") return counts.flag;
    if (choice === "type") return counts.type;
    if (choice === "registry") return counts.registry;
    return counts.ais_class;
  };

  const ships: Side = {
    id: "ships",
    choices: CHOICES,
    findable: (choice) => choice === "flag" || choice === "registry",
    most: 400,
    words: {
      title: "Ship filter", intro: "Shows only the ships you tick. The search still finds every ship.",
      close: "Close the ship filter", list: "Values, each with the number of ships held",
      openTip: "Choose which ships to show: flag, type, registered in, AIS class",
      offTip: "Switch on Ships to filter them",
    },
    clean: (raw) => cleanFilter(raw) as AnyFilter,
    fromSettings: (settings) => settings.ship_filter,
    emit: (filter) => bus.emit("ship-filter:set", cleanFilter(filter)),
    save: (filter, onLeave) => {
      if (onLeave) api.saveSettingsOnLeave({ ship_filter: cleanFilter(filter) });
      else bus.emit("settings:set", { ship_filter: cleanFilter(filter) });
    },
    counts: () => bus.latest("ship-filter:counts"),
    counted: shipCounted,
    tree: () => {
      shipTypes();
      return shipTreeMade;
    },
    flatRows: (choice, counted, rule) => valueRows(choice as "flag" | "registry" | "class", counted, rule),
    listed: (choice, counted, rule) => listedValues(choice as Choice, counted, rule, shipTypes()),
    coverage: (choice, counted, held) => coverageWords(choice as Choice, knownCount(choice as Choice, counted, held), held),
    findWords: (choice) => (choice === "flag" ? "Find a flag" : "Find a registry"),
    nothingWords: (choice, text) => nothingFoundWords(choice as Choice, text),
    summary: summaryWords,
    note: noteWords,
    fleetShown: (counts) => counts?.ships ?? 0,
    fleetHeld: (counts) => counts?.shipsHeld ?? 0,
    ...sideParts("ship-filter", "filter-side-ships"),
    filter: {}, tab: "flag", finds: new Map(), expanded: new Set(), saveTimer: 0, started: false,
  };

  const planeCounted = (choice: string): Counted => {
    const counts = bus.latest("plane-filter:counts");
    if (!counts) return [];
    return counts[choice as PlaneChoice] ?? [];
  };

  const planes: Side = {
    id: "planes",
    choices: PLANE_CHOICES,
    findable: (choice) => choice === "airline" || choice === "country",
    most: PLANE_LIST_AT_MOST,
    words: {
      title: "Plane filter", intro: "Shows only the planes you tick. The search still finds every plane.",
      close: "Close the plane filter", list: "Values, each with the number of planes held",
      openTip: "Choose which planes to show: airline, type, country, kind, altitude",
      offTip: "Switch on Planes to filter them",
    },
    clean: (raw) => cleanPlaneFilter(raw) as AnyFilter,
    fromSettings: (settings) => settings.plane_filter,
    emit: (filter) => bus.emit("plane-filter:set", cleanPlaneFilter(filter)),
    save: (filter, onLeave) => {
      if (onLeave) api.saveSettingsOnLeave({ plane_filter: cleanPlaneFilter(filter) });
      else bus.emit("settings:set", { plane_filter: cleanPlaneFilter(filter) });
    },
    counts: () => bus.latest("plane-filter:counts"),
    counted: planeCounted,
    tree: (counted, rule) => {
      const raw = bus.latest("state")?.plane_types;
      if (raw !== familiesFrom) {
        familiesFrom = raw;
        families = cleanFamilies(raw);
      }
      const extra: FactValue[] = counted.map(([value]) => value);
      if (rule) extra.push(...("only" in rule ? rule.only : rule.except));
      return familyTree(families, extra);
    },
    flatRows: (choice, counted, rule) =>
      planeValueRows(choice as Exclude<PlaneChoice, "type">, counted, rule, airlineNames()),
    listed: (choice, counted, rule, tree) => planeListedValues(choice as PlaneChoice, counted, rule, tree),
    coverage: (choice, counted, held) => planeCoverageWords(choice as PlaneChoice, planeKnownCount(counted, held), held,
      bus.latest("state")?.plane_airlines_from),
    findWords: (choice) => (choice === "airline" ? "Find an airline" : "Find a country"),
    nothingWords: (choice, text) => planeNothingFoundWords(choice as PlaneChoice, text),
    summary: planeSummaryWords,
    note: planeNoteWords,
    fleetShown: (counts) => counts?.planes ?? 0,
    fleetHeld: (counts) => counts?.planesHeld ?? counts?.planes ?? 0,
    ...sideParts("plane-filter", "filter-side-planes"),
    filter: {}, tab: "airline", finds: new Map(), expanded: new Set(), saveTimer: 0, started: false,
  };

  const sides: readonly Side[] = [ships, planes];

  let open = false;
  /** The side in front while the panel is open, and the one F opens next. */
  let front: Side = ships;
  /** Who asked for the panel, and whether with the keyboard: the keyboard goes back there. */
  let opener: HTMLElement | null = null;
  let byKeyboard = false;
  /** The side and choice the list on show was built for, its tree's key, and its rows by key. */
  let built: string | null = null;
  let builtTree = "";
  const rows = new Map<string, Row>();

  const layerOn = (side: Side): boolean => bus.latest("state")?.layers[side.id] ?? false;
  const findText = (side: Side): string => (side.findable(side.tab) ? side.finds.get(side.tab) ?? "" : "");

  // ---------------------------------------------------------------- the filter

  function save(side: Side): void {
    clearTimeout(side.saveTimer);
    side.saveTimer = 0;
    side.save(side.filter, false);
  }

  // The window closes (or reloads) within half a second of a tick: the waiting save goes at once.
  window.addEventListener("pagehide", () => {
    for (const side of sides) {
      if (side.saveTimer === 0) continue;
      clearTimeout(side.saveTimer);
      side.saveTimer = 0;
      side.save(side.filter, true);
    }
  });

  /** A new filter: on the map at once, saved a moment after the last change (at once: Clear). */
  function apply(side: Side, next: AnyFilter, saveNow = false): void {
    side.emit(next);
    clearTimeout(side.saveTimer);
    if (saveNow) save(side);
    else side.saveTimer = window.setTimeout(() => save(side), SAVE_AFTER_MS);
  }

  /** Every value listed in the choice in front, with those given added. */
  function listed(side: Side, extra: Iterable<FactValue> = []): FactValue[] {
    const counted = side.counted(side.tab);
    const rule = side.filter[side.tab];
    const values = side.listed(side.tab, counted, rule, side.tree(side.counted("type"), side.filter.type));
    for (const value of extra) if (!values.includes(value)) values.push(value);
    return values;
  }

  /** Ticks or unticks some values of the choice in front; the others stay as they are. */
  function tick(side: Side, values: readonly FactValue[], on: boolean): void {
    const rule = side.filter[side.tab];
    const changed = new Set(values);
    apply(side, withRule(side.filter, side.tab,
      writeRule(listed(side, values), (value) => (changed.has(value) ? on : allows(rule, value)), rule, side.most)));
  }

  /** "All" and "None": the rows on show, or (nothing in the find box) the whole choice. */
  function tickAll(on: boolean): void {
    const side = front;
    if (findText(side).trim() === "") {
      apply(side, withRule(side.filter, side.tab, on ? undefined : { only: [] }));
      return;
    }
    const values: FactValue[] = [];
    for (const row of rows.values()) if (!row.li.hidden) values.push(...(row.values ?? [row.value]));
    tick(side, values, on);
  }

  function clearFilter(side: Side, pressed: HTMLElement): void {
    const hadKeyboard = pressed.matches(":focus-visible");
    apply(side, {}, true);
    // The button that was pressed is now disabled or gone: the keyboard stays in the panel.
    if (open && hadKeyboard) tabOf(front)?.focus();
  }

  const tabOf = (side: Side): HTMLButtonElement | undefined => side.tabs.find((one) => one.dataset.choice === side.tab);

  // ---------------------------------------------------------------- the rows

  function makeRow(className: string, name: string, value: FactValue, values: readonly FactValue[] | null): Row {
    const li = el("li", className);
    const label = el("label");
    const input = el("input");
    input.type = "checkbox";
    const counter = el("span", "filter-count");
    label.append(input, el("span", "filter-name", name), counter);
    li.append(label);
    return { li, input, count: counter, name, value, values };
  }

  /** A flat choice: rows changed in place, new values before "not known". */
  function syncValues(side: Side, counted: Counted): void {
    const rule = side.filter[side.tab];
    const wanted = side.flatRows(side.tab, counted, rule);
    const keys = new Set<string>();
    for (const one of wanted) {
      const key = JSON.stringify(one.value);
      keys.add(key);
      let row = rows.get(key);
      if (!row) {
        row = makeRow("filter-row", one.name, one.value, null);
        row.li.dataset.value = key;
        rows.set(key, row);
        const last = rows.get("null")?.li;
        if (one.value !== null && last?.parentNode === list) list.insertBefore(row.li, last);
        else list.append(row.li);
      }
      setText(row.count, count(one.count));
      setTick(row.input, one.on ? "on" : "off");
    }
    // A value no ship or plane has any more (and the setting does not name) stays listed with 0 until the list is built again.
    for (const [key, row] of rows) {
      if (keys.has(key)) continue;
      setText(row.count, count(0));
      setTick(row.input, allows(rule, row.value) ? "on" : "off");
    }
  }

  /** Type: every group of the tree built once (again when its codes change), those nothing has hidden. */
  function syncTree(side: Side, counted: Counted): void {
    const rule = side.filter.type;
    const groups = side.tree(counted, rule);
    const key = treeShapeKey(groups);
    if (rows.size > 0 && key !== builtTree) {
      // A code joined or left "Other types" (or one took another's place): the list is built again where it stood.
      const scrolled = list.scrollTop;
      rows.clear();
      list.replaceChildren();
      list.scrollTop = scrolled;
    }
    builtTree = key;
    if (rows.size === 0) {
      for (const group of groups) {
        const head = makeRow("filter-group", group.label, null, group.kinds.flatMap((kind) => kind.values));
        head.li.dataset.group = group.id;
        if (canUnfold(group)) {
          const expand = el("button", "filter-expand");
          expand.type = "button";
          expand.setAttribute("aria-expanded", "false");
          expand.setAttribute("aria-label", `Kinds of ${group.label}`);
          expand.title = `Kinds of ${group.label}`;
          head.li.append(expand);
        } else {
          // Nothing to unfold ("Not reported" is its one row): a gap keeps the counts in line.
          const gap = el("span", "filter-expand-gap");
          gap.setAttribute("aria-hidden", "true");
          head.li.append(gap);
        }
        rows.set(`g:${group.id}`, head);
        list.append(head.li);
        group.kinds.forEach((kind, index) => {
          const sub = makeRow("filter-row filter-sub", kind.label, null, kind.values);
          sub.li.dataset.group = group.id;
          sub.li.dataset.value = JSON.stringify(kind.values);
          sub.li.hidden = true;
          rows.set(`k:${group.id}:${index}`, sub);
          list.append(sub.li);
        });
      }
    }
    const shown = new Map(treeRows(groups, counted, rule, side.id === "planes").map((row) => [row.id, row]));
    for (const group of groups) {
      const head = rows.get(`g:${group.id}`);
      if (!head) continue;
      const row = shown.get(group.id);
      head.li.hidden = !row;
      const unfolded = row !== undefined && side.expanded.has(group.id);
      const expand = head.li.querySelector<HTMLButtonElement>(".filter-expand");
      if (expand && expand.getAttribute("aria-expanded") !== String(unfolded)) {
        expand.setAttribute("aria-expanded", String(unfolded));
      }
      if (row) {
        setText(head.count, count(row.count));
        setTick(head.input, row.tick);
      }
      group.kinds.forEach((kind, index) => {
        const sub = rows.get(`k:${group.id}:${index}`);
        if (!sub) return;
        const kindRow = row?.kinds.find((one) => one.values === kind.values);
        sub.li.hidden = !unfolded || !kindRow;
        if (kindRow) {
          setText(sub.count, count(kindRow.count));
          setTick(sub.input, kindRow.tick);
        }
      });
    }
  }

  /** The find box: only the rows whose words hold its text are on show. */
  function applyFind(): void {
    const side = front;
    const text = findText(side);
    let any = false;
    if (side.findable(side.tab)) {
      for (const row of rows.values()) {
        row.li.hidden = !findMatches(row.name, text);
        any ||= !row.li.hidden;
      }
    }
    const words = side.findable(side.tab) && text.trim() !== "" && !any ? side.nothingWords(side.tab, text) : "";
    setText(nothing, words);
    nothing.hidden = words === "";
  }

  function syncList(): void {
    const side = front;
    const want = `${side.id}:${side.tab}`;
    if (built !== want) {
      built = want;
      builtTree = "";
      rows.clear();
      list.replaceChildren();
      list.scrollTop = 0;
    }
    if (side.tab === "type") syncTree(side, side.counted("type"));
    else syncValues(side, side.counted(side.tab));
    applyFind();
  }

  // ---------------------------------------------------------------- showing it

  function renderPanel(): void {
    const side = front;
    const filtering = isFilteringAny(side.filter);
    panel.dataset.side = side.id;
    panel.setAttribute("aria-label", side.words.title);
    setText(heading, side.words.title);
    setText(intro, side.words.intro);
    closer.setAttribute("aria-label", side.words.close);
    closer.title = `${side.words.close} (Esc)`;
    list.setAttribute("aria-label", side.words.list);
    for (const one of sides) {
      one.tablist.hidden = one !== side;
      one.sideTab.setAttribute("aria-selected", String(one === side));
      one.sideTab.tabIndex = one === side ? 0 : -1;
      const on = layerOn(one);
      one.sideTab.disabled = !on;
      one.sideTab.dataset.active = String(isFilteringAny(one.filter));
      const tip = on ? `Filter ${one.id}` : one.words.offTip;
      if (one.sideTab.dataset.tip !== tip) setTip(one.sideTab, tip);
    }
    for (const one of side.tabs) {
      const choice = one.dataset.choice!;
      one.setAttribute("aria-selected", String(choice === side.tab));
      one.dataset.active = String(side.filter[choice] !== undefined);
    }
    body.setAttribute("aria-labelledby", `${side.id === "ships" ? "ship" : "plane"}-filter-tab-${side.tab}`);
    const findable = side.findable(side.tab);
    find.hidden = !findable;
    if (findable) {
      const words = side.findWords(side.tab);
      if (find.placeholder !== words) {
        find.placeholder = words;
        find.setAttribute("aria-label", words);
      }
      if (find.value !== findText(side)) find.value = findText(side);
    }
    syncList();
    // The panel's own counts: sent when it opens, at every change of the filter, and then about once a second.
    const counts = side.counts();
    const fleet = bus.latest("fleet:counts");
    const held = counts?.held ?? side.fleetHeld(fleet);
    const words = side.coverage(side.tab, side.counted(side.tab), held);
    setText(coverage, words);
    coverage.hidden = words === "";
    setText(summary, side.summary(counts?.shown ?? side.fleetShown(fleet), held, filtering));
    clear.disabled = !filtering;
  }

  function renderSide(side: Side): void {
    const on = layerOn(side);
    const filtering = isFilteringAny(side.filter);
    side.button.disabled = !on;
    const tip = on ? side.words.openTip : side.words.offTip;
    if (side.button.dataset.tip !== tip) setTip(side.button, tip);
    side.button.dataset.active = String(filtering);
    setText(side.buttonText, filtering ? "Filter on" : "Filter");
    side.button.setAttribute("aria-expanded", String(open && front === side));
    // The line over the map: while the layer is on, a filter is set and the panel is closed (or on the other side).
    const counts = bus.latest("fleet:counts");
    const noted = on && filtering && !(open && front === side);
    if (noted) setText(side.noteText, side.note(side.fleetShown(counts), side.fleetHeld(counts)));
    side.noteBox.hidden = !noted;
  }

  function render(): void {
    for (const side of sides) renderSide(side);
    placeNote();
    if (open) renderPanel();
  }

  /**
   * A news alert banner, centred at the top of the map, would lie over the
   * lines on a narrow map (and over their Clear): while it does, the lines
   * (and the sources' notes under them) stand below the banner instead.
   */
  function placeNote(): void {
    let shift = 0;
    const top = sides.find((side) => !side.noteBox.hidden)?.noteBox;
    if (top && !alerts.hidden) {
      const banner = alerts.getBoundingClientRect();
      let left = Infinity, right = -Infinity;
      for (const side of sides) {
        if (side.noteBox.hidden) continue;
        const line = side.noteBox.getBoundingClientRect();
        left = Math.min(left, line.left);
        right = Math.max(right, line.right);
      }
      if (banner.height > 0 && banner.left < right && left < banner.right) {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        // The first line's own place is 0.9rem below the map's top; it goes 0.4rem below the banner.
        shift = Math.max(0, Math.ceil(banner.bottom + 0.4 * rem - (mapArea.getBoundingClientRect().top + 0.9 * rem)));
      }
    }
    const value = `${shift}px`;
    const root = document.documentElement.style;
    if (root.getPropertyValue("--filter-note-shift") !== value) root.setProperty("--filter-note-shift", value);
  }
  // The banner comes, goes, opens its list; the map narrows beside the details; the lines' words change.
  new ResizeObserver(() => placeNote()).observe(alerts);
  new ResizeObserver(() => placeNote()).observe(mapArea);
  for (const side of sides) new ResizeObserver(() => placeNote()).observe(side.noteBox);

  /** Opens the panel on a side (or brings that side to the front), or closes it. */
  function setOpen(next: boolean, keyboard = false, side: Side = front): void {
    if (next) {
      if (!layerOn(side)) return;
      if (open) {
        if (side !== front) showSide(side, keyboard);
        return;
      }
      const active = document.activeElement;
      opener = active instanceof HTMLElement && active !== document.body ? active : null;
      byKeyboard = keyboard;
      open = true;
      front = side;
      // It slides in from the left, the toolbar's side, never over the toolbar (ui/slide.ts).
      slidePanel(panel, true, { side: "left", clip: true });
      panel.dataset.open = "true";
      built = null;
      // The map side counts at once, and then about once a second while the panel is open.
      bus.emit("ship-filter:panel", { open: true, side: front.id });
      render();
      // The keyboard goes into the panel (to the tab in front) only when it was the keyboard that asked.
      if (byKeyboard) tabOf(front)?.focus();
      return;
    }
    if (!open) return;
    const active = document.activeElement;
    const inPanel = active !== null && panel.contains(active);
    const keyboardInside = inPanel && (active as HTMLElement).matches(":focus-visible");
    open = false;
    // Its rows go once it has slid away (not before: they would vanish from the panel as it leaves).
    slidePanel(panel, false, { side: "left", clip: true, closed: () => { if (!open) list.replaceChildren(); } });
    panel.dataset.open = "false";
    bus.emit("ship-filter:panel", { open: false, side: front.id });
    rows.clear();
    built = null;
    // Opened again, it starts with every row in sight: "All" and "None" then mean the whole choice.
    for (const one of sides) one.finds.clear();
    find.value = "";
    if (byKeyboard || keyboardInside) {
      // Back to where the panel was asked for, unless the keyboard has already gone elsewhere.
      if (inPanel || document.activeElement === document.body || document.activeElement === null) {
        const back = opener?.isConnected && !opener.hidden && !(opener as HTMLButtonElement).disabled ? opener : null;
        if (back) back.focus();
        else (document.activeElement as HTMLElement | null)?.blur();
      }
    } else if (inPanel && active instanceof HTMLElement) {
      active.blur();
    }
    opener = null;
    byKeyboard = false;
    render();
  }

  /** The open panel turns to its other side. */
  function showSide(side: Side, keyboard: boolean): void {
    if (side === front || !layerOn(side)) return;
    front = side;
    built = null;
    find.value = "";
    bus.emit("ship-filter:panel", { open: true, side: front.id });
    render();
    if (keyboard) side.sideTab.focus();
  }

  /** Which side F and the Settings hand-over open: the one last shown, else the other, while its layer is on. */
  function preferred(): Side {
    if (layerOn(front)) return front;
    return sides.find((side) => layerOn(side)) ?? front;
  }

  closePanel = () => {
    if (!open) return false;
    setOpen(false);
    return true;
  };
  togglePanel = (keyboard) => (open ? setOpen(false) : setOpen(true, keyboard, preferred()));
  openPanel = (keyboard) => setOpen(true, keyboard, ships);
  // The Favourites list (ui/favourites.ts) stands in the same spot: it opening closes the filter.
  bus.on("favourites:panel", ({ open: listOpened }) => { if (listOpened) setOpen(false); });

  function choose(side: Side, choice: string): void {
    if (choice === side.tab) return;
    side.tab = choice;
    render();
  }

  // ---------------------------------------------------------------- what the user does

  for (const side of sides) {
    side.button.addEventListener("click", (event) => {
      const keyboard = event.detail === 0;
      // A click with the mouse leaves no focus box on the button for nobody.
      if (!keyboard && !side.button.matches(":focus-visible")) side.button.blur();
      if (open && front === side) setOpen(false);
      else setOpen(true, keyboard, side);
    });
    side.noteOpen.addEventListener("click", (event) => setOpen(true, event.detail === 0, side));
    side.noteClear.addEventListener("click", () => clearFilter(side, side.noteClear));
    for (const one of side.tabs) one.addEventListener("click", () => choose(side, one.dataset.choice!));
    side.tablist.addEventListener("keydown", (event) => {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const at = side.tabs.indexOf(document.activeElement as HTMLButtonElement);
      if (at < 0) return;
      event.preventDefault();
      const next = side.tabs[(at + (event.key === "ArrowRight" ? 1 : side.tabs.length - 1)) % side.tabs.length]!;
      choose(side, next.dataset.choice!);
      next.focus();
    });
    side.sideTab.addEventListener("click", (event) => showSide(side, event.detail === 0));
  }
  sideList.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const other = sides.find((side) => side !== front);
    if (other && layerOn(other)) showSide(other, true);
  });
  closer.addEventListener("click", () => setOpen(false));
  clear.addEventListener("click", () => clearFilter(front, clear));
  all.addEventListener("click", () => tickAll(true));
  none.addEventListener("click", () => tickAll(false));
  find.addEventListener("input", () => {
    if (!front.findable(front.tab)) return;
    front.finds.set(front.tab, find.value);
    applyFind();
  });
  // Esc anywhere in the panel closes it, whatever is in the find box; nothing else of Esc's order happens.
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
  });
  list.addEventListener("change", (event) => {
    const input = event.target instanceof HTMLInputElement ? event.target : null;
    const li = input?.closest("li");
    if (!input || !li) return;
    const row = [...rows.values()].find((one) => one.li === li);
    if (!row) return;
    tick(front, row.values ?? [row.value], input.checked);
  });
  list.addEventListener("click", (event) => {
    const expand = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button.filter-expand") : null;
    const group = expand?.closest("li")?.dataset.group;
    if (!expand || !group) return;
    if (front.expanded.has(group)) front.expanded.delete(group);
    else front.expanded.add(group);
    render();
  });

  // ---------------------------------------------------------------- what the rest says

  watch("state", (state) => {
    for (const side of sides) {
      if (!side.started && state.settings) {
        side.started = true;
        side.emit(side.clean(side.fromSettings(state.settings)));
      }
    }
    // The layer in front off: nothing to filter there. The panel closes; the filter is kept for when it comes back.
    if (open && !state.layers[front.id]) setOpen(false);
    render();
  });
  watch("ship-filter:set", (next) => {
    ships.filter = next as AnyFilter;
    render();
  });
  watch("plane-filter:set", (next) => {
    planes.filter = next as AnyFilter;
    render();
  });
  watch("fleet:counts", render);
  watch("ship-filter:counts", () => { if (open && front === ships) renderPanel(); });
  watch("plane-filter:counts", () => { if (open && front === planes) renderPanel(); });
}
