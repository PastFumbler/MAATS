// The ship filter (docs/ARCHITECTURE.md, "Ship filters"): the Filter button
// under the Ships switch, the panel with its four choices (Flag, Type,
// Registered in, AIS class), and the line over the map while a filter is set
// ("Filtered: 1,204 of 18,900 ships", with Clear). The rules are in
// filterlogic.ts; the map side (fleet.ts) does the judging and the counting.
//
// A tick takes effect on the map at once ("ship-filter:set"); the setting is
// saved half a second after the last tick, and at once for Clear. The panel
// stands over the map and does not close on a click on the map: the user pans
// and watches the dots change. Every word in it is put in as plain text.
//
// The rows of a choice keep their order while they are on show, and are
// changed in place when the counts change (about once a second): a row never
// jumps away under the pointer. A value that arrives meanwhile joins the end.

import { api } from "../api";
import { bus, type Events } from "../bus";
import {
  allows, cleanFilter, cleanTypeTree, coverageWords, findMatches, isFiltering, knownCount, listedValues,
  noteWords, nothingFoundWords, ruleOf, SAVE_AFTER_MS, summaryWords, typeRows, valueRows, withRule, writeRule,
} from "../filterlogic";
import type { Choice, Counted, FactValue, Tick } from "../filterlogic";
import type { ShipFilter, ShipTypeGroup } from "../protocol";
import { count } from "./format";
import { byId, el, watch } from "./kit";
import { setTip } from "./tooltip";

const OPEN_TIP = "Choose which ships to show: flag, type, registered in, AIS class";
const OFF_TIP = "Switch on Ships to filter them";

let closePanel: () => boolean = () => false;
let togglePanel: (byKeyboard: boolean) => void = () => { /* not ready yet */ };
let openPanel: (byKeyboard: boolean) => void = () => { /* not ready yet */ };

/** Esc: closes the ship filter panel if it is open. True if it was. */
export function closeShipFilter(): boolean {
  return closePanel();
}

/** F: opens or closes the ship filter panel (only while Ships is on). */
export function toggleShipFilter(): void {
  togglePanel(true);
}

/**
 * Opens the ship filter panel (only while Ships is on); never closes it. The
 * Settings panel hands over to it this way. Opening it closes Settings: the
 * panel says so on the bus ("ship-filter:panel"), and Settings obeys.
 */
export function openShipFilter(byKeyboard = false): void {
  openPanel(byKeyboard);
}

type Counts = Events["ship-filter:counts"];

/** One row on show: its element, its box, its count, and what it stands for. */
interface Row {
  li: HTMLLIElement;
  input: HTMLInputElement;
  count: HTMLElement;
  name: string;
  /** A value of Flag, Registered in or AIS class; the numbers of a type group or detailed type. */
  value: FactValue;
  numbers: number[] | null;
}

function countedFor(choice: Choice, counts: Counts | undefined): Counted {
  if (!counts) return [];
  if (choice === "flag") return counts.flag;
  if (choice === "type") return counts.type;
  if (choice === "registry") return counts.registry;
  return counts.ais_class;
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

export function initFilters(): void {
  const button = byId<HTMLButtonElement>("ship-filter-open");
  const buttonText = byId("ship-filter-open-text");
  const panel = byId("ship-filter");
  const closer = byId<HTMLButtonElement>("ship-filter-close");
  const tablist = byId("ship-filter-tabs");
  const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('button[role="tab"]')];
  const body = byId("ship-filter-body");
  const find = byId<HTMLInputElement>("ship-filter-find");
  const all = byId<HTMLButtonElement>("ship-filter-all");
  const none = byId<HTMLButtonElement>("ship-filter-none");
  const coverage = byId("ship-filter-coverage");
  const list = byId<HTMLUListElement>("ship-filter-list");
  const nothing = byId("ship-filter-nothing");
  const summary = byId("ship-filter-summary");
  const clear = byId<HTMLButtonElement>("ship-filter-clear");
  const note = byId("ship-filter-note");
  const noteOpen = byId<HTMLButtonElement>("ship-filter-note-open");
  const noteText = byId("ship-filter-note-text");
  const noteClear = byId<HTMLButtonElement>("ship-filter-note-clear");
  const alerts = byId("alerts");
  const mapArea = byId("map");

  /** The filter in force. */
  let filter: ShipFilter = {};
  /** The filter of the settings has been taken in (once, from the first state). */
  let started = false;
  let open = false;
  let tab: Choice = "flag";
  const finds: Record<"flag" | "registry", string> = { flag: "", registry: "" };
  /** The type groups whose detailed types are on show. */
  const expanded = new Set<string>();
  let saveTimer = 0;
  /** Who asked for the panel, and whether with the keyboard: the keyboard goes back there. */
  let opener: HTMLElement | null = null;
  let byKeyboard = false;
  /** The choice the list on show was built for, and its rows by key. */
  let built: Choice | null = null;
  const rows = new Map<string, Row>();
  let treeFrom: unknown = Symbol("none");
  let tree: readonly ShipTypeGroup[] = [];

  const shipsOn = (): boolean => bus.latest("state")?.layers.ships ?? false;
  const findable = (): boolean => tab === "flag" || tab === "registry";
  const findText = (): string => (tab === "flag" || tab === "registry" ? finds[tab] : "");

  function typeTree(): readonly ShipTypeGroup[] {
    const raw = bus.latest("state")?.ship_types;
    if (raw !== treeFrom) {
      treeFrom = raw;
      tree = cleanTypeTree(raw);
    }
    return tree;
  }

  // ---------------------------------------------------------------- the filter

  function save(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    bus.emit("settings:set", { ship_filter: filter });
  }

  // The window closes (or reloads) within half a second of a tick: the waiting save goes at once.
  window.addEventListener("pagehide", () => {
    if (saveTimer === 0) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    api.saveSettingsOnLeave({ ship_filter: filter });
  });

  /** A new filter: on the map at once, saved a moment after the last change (at once: Clear). */
  function apply(next: ShipFilter, saveNow = false): void {
    bus.emit("ship-filter:set", cleanFilter(next));
    clearTimeout(saveTimer);
    if (saveNow) save();
    else saveTimer = window.setTimeout(save, SAVE_AFTER_MS);
  }

  /** Every value listed in the choice in front, with those given added. */
  function listed(extra: Iterable<FactValue> = []): FactValue[] {
    const values = listedValues(tab, countedFor(tab, bus.latest("ship-filter:counts")), ruleOf(filter, tab), typeTree());
    for (const value of extra) if (!values.includes(value)) values.push(value);
    return values;
  }

  /** Ticks or unticks some values of the choice in front; the others stay as they are. */
  function tick(values: readonly FactValue[], on: boolean): void {
    const rule = ruleOf(filter, tab);
    const changed = new Set(values);
    apply(withRule(filter, tab, writeRule(listed(values), (value) => (changed.has(value) ? on : allows(rule, value)), rule)));
  }

  /** "All" and "None": the rows on show, or (nothing in the find box) the whole choice. */
  function tickAll(on: boolean): void {
    if (findText().trim() === "") {
      apply(withRule(filter, tab, on ? undefined : { only: [] }));
      return;
    }
    const values: FactValue[] = [];
    for (const row of rows.values()) if (!row.li.hidden) values.push(...(row.numbers ?? [row.value]));
    tick(values, on);
  }

  function clearFilter(): void {
    const hadKeyboard = clear.matches(":focus-visible") || noteClear.matches(":focus-visible");
    apply({}, true);
    // The button that was pressed is now disabled or gone: the keyboard stays in the panel.
    if (open && hadKeyboard) tabs.find((one) => one.dataset.choice === tab)?.focus();
  }

  // ---------------------------------------------------------------- the rows

  function makeRow(className: string, name: string, value: FactValue, numbers: number[] | null): Row {
    const li = el("li", className);
    const label = el("label");
    const input = el("input");
    input.type = "checkbox";
    const counter = el("span", "filter-count");
    label.append(input, el("span", "filter-name", name), counter);
    li.append(label);
    return { li, input, count: counter, name, value, numbers };
  }

  /** Flag, Registered in, AIS class: rows changed in place, new values before "not known". */
  function syncValues(choice: "flag" | "registry" | "class", counted: Counted): void {
    const rule = ruleOf(filter, choice);
    const wanted = valueRows(choice, counted, rule);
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
    // A value no ship has any more (and the setting does not name) stays listed with 0 until the list is built again.
    for (const [key, row] of rows) {
      if (keys.has(key)) continue;
      setText(row.count, count(0));
      setTick(row.input, allows(rule, row.value) ? "on" : "off");
    }
  }

  /** Type: every group of the tree built once, those no ship has (and the setting does not name) hidden. */
  function syncTypes(counted: Counted): void {
    const groups = typeTree();
    if (rows.size === 0) {
      for (const group of groups) {
        const head = makeRow("filter-group", group.label, null, group.kinds.flatMap((kind) => kind.numbers));
        head.li.dataset.group = group.id;
        const expand = el("button", "filter-expand");
        expand.type = "button";
        expand.setAttribute("aria-expanded", "false");
        expand.setAttribute("aria-label", `Kinds of ${group.label}`);
        expand.title = `Kinds of ${group.label}`;
        head.li.append(expand);
        rows.set(`g:${group.id}`, head);
        list.append(head.li);
        group.kinds.forEach((kind, index) => {
          const sub = makeRow("filter-row filter-sub", kind.label, null, kind.numbers);
          sub.li.dataset.group = group.id;
          sub.li.dataset.value = JSON.stringify(kind.numbers);
          sub.li.hidden = true;
          rows.set(`k:${group.id}:${index}`, sub);
          list.append(sub.li);
        });
      }
    }
    const shown = new Map(typeRows(groups, counted, ruleOf(filter, "type")).map((row) => [row.id, row]));
    for (const group of groups) {
      const head = rows.get(`g:${group.id}`);
      if (!head) continue;
      const row = shown.get(group.id);
      head.li.hidden = !row;
      const unfolded = row !== undefined && expanded.has(group.id);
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
        const kindRow = row?.kinds.find((one) => one.label === kind.label && one.numbers === kind.numbers);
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
    const text = findText();
    let any = false;
    if (findable()) {
      for (const row of rows.values()) {
        row.li.hidden = !findMatches(row.name, text);
        any ||= !row.li.hidden;
      }
    }
    const words = findable() && text.trim() !== "" && !any ? nothingFoundWords(tab, text) : "";
    setText(nothing, words);
    nothing.hidden = words === "";
  }

  function syncList(): void {
    const counts = bus.latest("ship-filter:counts");
    if (built !== tab) {
      built = tab;
      rows.clear();
      list.replaceChildren();
      list.scrollTop = 0;
    }
    if (tab === "type") syncTypes(countedFor("type", counts));
    else syncValues(tab, countedFor(tab, counts));
    applyFind();
  }

  // ---------------------------------------------------------------- showing it

  function renderPanel(): void {
    const filtering = isFiltering(filter);
    for (const one of tabs) {
      const choice = one.dataset.choice as Choice;
      one.setAttribute("aria-selected", String(choice === tab));
      one.dataset.active = String(filter[choice] !== undefined);
    }
    body.setAttribute("aria-labelledby", `ship-filter-tab-${tab}`);
    find.hidden = !findable();
    if (findable()) {
      const words = tab === "flag" ? "Find a flag" : "Find a registry";
      if (find.placeholder !== words) {
        find.placeholder = words;
        find.setAttribute("aria-label", words);
      }
      if (find.value !== findText()) find.value = findText();
    }
    syncList();
    // The panel's own counts: sent when it opens, at every change of the filter, and then about once a second.
    const counts = bus.latest("ship-filter:counts");
    const fleet = bus.latest("fleet:counts");
    const held = counts?.held ?? fleet?.shipsHeld ?? 0;
    const words = coverageWords(tab, knownCount(tab, countedFor(tab, counts), held), held);
    setText(coverage, words);
    coverage.hidden = words === "";
    setText(summary, summaryWords(counts?.shown ?? fleet?.ships ?? 0, held, filtering));
    clear.disabled = !filtering;
  }

  function render(): void {
    const on = shipsOn();
    const filtering = isFiltering(filter);
    button.disabled = !on;
    const tip = on ? OPEN_TIP : OFF_TIP;
    if (button.dataset.tip !== tip) setTip(button, tip);
    button.dataset.active = String(filtering);
    setText(buttonText, filtering ? "Filter on" : "Filter");
    button.setAttribute("aria-expanded", String(open));
    // The line over the map: while Ships is on, a filter is set and the panel is closed.
    const counts = bus.latest("fleet:counts");
    const noted = on && filtering && !open;
    if (noted) setText(noteText, noteWords(counts?.ships ?? 0, counts?.shipsHeld ?? 0));
    note.hidden = !noted;
    placeNote();
    if (open) renderPanel();
  }

  /**
   * A news alert banner, centred at the top of the map, would lie over the
   * line on a narrow map (and over its Clear): while it does, the line (and
   * the sources' notes under it) stand below the banner instead.
   */
  function placeNote(): void {
    let shift = 0;
    if (!note.hidden && !alerts.hidden) {
      const banner = alerts.getBoundingClientRect();
      const line = note.getBoundingClientRect();
      if (banner.height > 0 && banner.left < line.right && line.left < banner.right) {
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        // The line's own place is 0.9rem below the map's top; it goes 0.4rem below the banner.
        shift = Math.max(0, Math.ceil(banner.bottom + 0.4 * rem - (mapArea.getBoundingClientRect().top + 0.9 * rem)));
      }
    }
    const value = `${shift}px`;
    const root = document.documentElement.style;
    if (root.getPropertyValue("--filter-note-shift") !== value) root.setProperty("--filter-note-shift", value);
  }
  // The banner comes, goes, opens its list; the map narrows beside the details; the line's words change.
  new ResizeObserver(() => placeNote()).observe(alerts);
  new ResizeObserver(() => placeNote()).observe(mapArea);
  new ResizeObserver(() => placeNote()).observe(note);

  function setOpen(next: boolean, keyboard = false): void {
    if (next === open || (next && !shipsOn())) return;
    if (next) {
      const active = document.activeElement;
      opener = active instanceof HTMLElement && active !== document.body ? active : null;
      byKeyboard = keyboard;
      open = true;
      panel.hidden = false;
      panel.dataset.open = "true";
      built = null;
      // The map side counts at once, and then about once a second while the panel is open.
      bus.emit("ship-filter:panel", { open: true });
      render();
      // The keyboard goes into the panel (to the tab in front) only when it was the keyboard that asked.
      if (byKeyboard) tabs.find((one) => one.dataset.choice === tab)?.focus();
      return;
    }
    const active = document.activeElement;
    const inPanel = active !== null && panel.contains(active);
    const keyboardInside = inPanel && (active as HTMLElement).matches(":focus-visible");
    open = false;
    panel.hidden = true;
    panel.dataset.open = "false";
    bus.emit("ship-filter:panel", { open: false });
    rows.clear();
    list.replaceChildren();
    built = null;
    // Opened again, it starts with every row in sight: "All" and "None" then mean the whole choice.
    finds.flag = finds.registry = "";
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

  closePanel = () => {
    if (!open) return false;
    setOpen(false);
    return true;
  };
  togglePanel = (keyboard) => setOpen(!open, keyboard);
  openPanel = (keyboard) => setOpen(true, keyboard);

  function choose(choice: Choice): void {
    if (choice === tab) return;
    tab = choice;
    render();
  }

  // ---------------------------------------------------------------- what the user does

  button.addEventListener("click", (event) => {
    const keyboard = event.detail === 0;
    // A click with the mouse leaves no focus box on the button for nobody.
    if (!keyboard && !button.matches(":focus-visible")) button.blur();
    setOpen(!open, keyboard);
  });
  noteOpen.addEventListener("click", (event) => setOpen(true, event.detail === 0));
  noteClear.addEventListener("click", clearFilter);
  closer.addEventListener("click", () => setOpen(false));
  clear.addEventListener("click", clearFilter);
  all.addEventListener("click", () => tickAll(true));
  none.addEventListener("click", () => tickAll(false));
  for (const one of tabs) one.addEventListener("click", () => choose(one.dataset.choice as Choice));
  tablist.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const at = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    event.preventDefault();
    const next = tabs[(at + (event.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
    choose(next.dataset.choice as Choice);
    next.focus();
  });
  find.addEventListener("input", () => {
    if (tab !== "flag" && tab !== "registry") return;
    finds[tab] = find.value;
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
    tick(row.numbers ?? [row.value], input.checked);
  });
  list.addEventListener("click", (event) => {
    const expand = event.target instanceof Element ? event.target.closest<HTMLButtonElement>("button.filter-expand") : null;
    const group = expand?.closest("li")?.dataset.group;
    if (!expand || !group) return;
    if (expanded.has(group)) expanded.delete(group);
    else expanded.add(group);
    render();
  });

  // ---------------------------------------------------------------- what the rest says

  watch("state", (state) => {
    if (!started && state.settings) {
      started = true;
      bus.emit("ship-filter:set", cleanFilter(state.settings.ship_filter));
    }
    // Ships off: nothing to filter. The panel closes; the filter is kept for when they come back.
    if (!state.layers.ships && open) setOpen(false);
    render();
  });
  watch("ship-filter:set", (next) => {
    filter = next;
    render();
  });
  watch("fleet:counts", render);
  watch("ship-filter:counts", () => { if (open) renderPanel(); });
}
