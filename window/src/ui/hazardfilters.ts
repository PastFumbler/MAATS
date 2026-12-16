// The hazard filters (docs/ARCHITECTURE.md, "Hazard filters"): ONE state for
// the map, the alert banner, the Hazards switch and the folded "Filters" block
// of the Settings panel's Hazards tab. Tick boxes per kind (with the kind's
// sign and how many are held), All and None, and "How serious": All, Serious
// and up, Severe only. A hazard that does not pass is not drawn, cannot be
// pointed at, is not counted on the switch and never flashes; the one open on
// its card stays. Remembered between starts as the setting `hazard_filter`,
// saved half a second after the last change and at once on pagehide; the map
// follows every change at once through the bus event "hazard-filter:set".
//
// The compact Filter button under the Hazards switch opens Settings on the
// Hazards tab with the block unfolded. Every word is put in as plain text.

import { api } from "../api";
import { bus } from "../bus";
import { hazardSignSvg } from "../hazardglyphs";
import {
  cleanHazardFilter, filterWords, HAZARD_KIND_PLURALS, isFiltering, kindCounts, NO_HAZARD_FILTER, passingCount,
  SAVE_AFTER_MS, sameFilter, settingOf, summaryWords, withAllKinds, withKind, withMinSeverity,
} from "../hazardfilterlogic";
import type { HazardFilter, HazardSeverity } from "../hazardfilterlogic";
import { HAZARD_KINDS } from "../hazardlogic";
import type { HazardKind } from "../protocol";
import { byId, el, watch } from "./kit";
import { openSettings } from "./settings";
import { setTip } from "./tooltip";

const OPEN_TIP = "Choose which hazards to show: kind and how serious";
const OFF_TIP = "Switch on Hazards to filter them";
/** For this long after a change here, a state still on its way from an earlier save cannot undo it. */
const OWN_CHANGE_MS = 3000;

let filter: HazardFilter = NO_HAZARD_FILTER;
let saveTimer = 0;
let started = false;
/** When this window last changed the filter (performance.now()). */
let changedAt = -Infinity;
let unfoldImpl: (byKeyboard: boolean) => void = () => { /* not ready yet */ };

/** The hazard filter in force. */
export function hazardFilter(): HazardFilter {
  return filter;
}

function save(): void {
  clearTimeout(saveTimer);
  saveTimer = 0;
  bus.emit("settings:set", { hazard_filter: settingOf(filter) });
}

/** A new filter: on the map at once, saved a moment later. */
export function setHazardFilter(next: HazardFilter): void {
  if (sameFilter(next, filter)) return;
  filter = next;
  changedAt = performance.now();
  bus.emit("hazard-filter:set", filter);
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(save, SAVE_AFTER_MS);
}

/** The toolbar's Filter button: Settings opens on the Hazards tab, the filters unfolded. */
export function openHazardFilters(byKeyboard = false): void {
  unfoldImpl(byKeyboard);
}

export function initHazardFilters(): void {
  const toolButton = byId<HTMLButtonElement>("hazard-filter-open");
  const toolText = byId("hazard-filter-open-text");
  const fold = byId<HTMLButtonElement>("hazard-filters-open");
  const foldText = byId("hazard-filters-words");
  const block = byId("hazard-filters");
  const kinds = byId("hazard-filter-kinds");
  const severity = byId("hazard-filter-severity");
  const summary = byId("hazard-filter-summary");

  // ---------------------------------------------------------------- the tick boxes, made once

  const boxes = HAZARD_KINDS.map((kind) => {
    const label = el("label", "news-topic hazard-kind");
    label.dataset.kind = kind;
    const box = el("input");
    box.type = "checkbox";
    box.dataset.kind = kind;
    const sign = el("span", "hazard-sign-box hazard-kind-sign");
    sign.append(hazardSignSvg(kind));
    label.append(box, sign, el("span", "news-topic-name", HAZARD_KIND_PLURALS[kind]), " ", el("span", "news-topic-count"));
    return label;
  });
  const both = el("div", "news-topic-all");
  for (const [which, words] of [["all", "All"], ["none", "None"]] as const) {
    const button = el("button", "news-topic-button", words);
    button.type = "button";
    button.dataset.kinds = which;
    both.append(button);
  }
  kinds.replaceChildren(...boxes, both);

  kinds.addEventListener("change", (event) => {
    const box = event.target instanceof HTMLInputElement ? event.target : null;
    const kind = box?.dataset.kind;
    if (box && kind && (HAZARD_KINDS as readonly string[]).includes(kind)) {
      setHazardFilter(withKind(filter, kind as HazardKind, box.checked));
    }
  });
  kinds.addEventListener("click", (event) => {
    const which = event.target instanceof Element
      ? event.target.closest<HTMLElement>("[data-kinds]")?.dataset.kinds : undefined;
    if (which === "all" || which === "none") setHazardFilter(withAllKinds(filter, which === "all"));
  });
  severity.addEventListener("click", (event) => {
    const choice = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-severity]") : null;
    const value = Number(choice?.dataset.severity);
    if (value === 1 || value === 2 || value === 3) setHazardFilter(withMinSeverity(filter, value as HazardSeverity));
  });
  // Left and Right (Up and Down) move the choice, as in any group of radio buttons.
  severity.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = Math.min(3, Math.max(1, filter.minSeverity + step)) as HazardSeverity;
    setHazardFilter(withMinSeverity(filter, next));
    severity.querySelector<HTMLElement>(`[data-severity="${next}"]`)?.focus();
  });

  // ---------------------------------------------------------------- folding

  function setUnfolded(open: boolean): void {
    block.hidden = !open;
    fold.setAttribute("aria-expanded", String(open));
  }
  fold.addEventListener("click", () => setUnfolded(fold.getAttribute("aria-expanded") !== "true"));

  unfoldImpl = (byKeyboard) => {
    openSettings("hazards", false);
    setUnfolded(true);
    fold.scrollIntoView({ block: "nearest" });
    // The keyboard goes to the first tick box only when it was the keyboard that asked.
    if (byKeyboard) block.querySelector<HTMLInputElement>("input[data-kind]")?.focus();
  };
  toolButton.addEventListener("click", (event) => openHazardFilters(event.detail === 0));

  // ---------------------------------------------------------------- what is on show

  const setText = (node: HTMLElement, text: string): void => {
    if (node.textContent !== text) node.textContent = text;
  };

  function render(): void {
    const held = bus.latest("hazards")?.hazards ?? [];
    const counts = kindCounts(held);
    for (const label of boxes) {
      const kind = label.dataset.kind as HazardKind;
      const box = label.querySelector<HTMLInputElement>("input")!;
      const ticked = !filter.kindsOff.includes(kind);
      if (box.checked !== ticked) box.checked = ticked;
      const n = counts.get(kind) ?? 0;
      setText(label.querySelector<HTMLElement>(".news-topic-count")!, String(n));
      label.dataset.empty = String(n === 0);
    }
    // All is greyed with every kind ticked, None with none. Had the keyboard the one now greyed (it was just
    // pressed, or a change came from another window), it goes to the other of the pair, not to nowhere.
    const had = document.activeElement;
    const pair = [...kinds.querySelectorAll<HTMLButtonElement>("[data-kinds]")];
    for (const button of pair) {
      button.disabled = button.dataset.kinds === "all" ? filter.kindsOff.length === 0
        : filter.kindsOff.length === HAZARD_KINDS.length;
    }
    if (had instanceof HTMLButtonElement && pair.includes(had) && had.disabled) {
      pair.find((button) => button !== had && !button.disabled)?.focus();
    }
    for (const choice of severity.querySelectorAll<HTMLElement>("[data-severity]")) {
      const chosen = Number(choice.dataset.severity) === filter.minSeverity;
      choice.setAttribute("aria-checked", String(chosen));
      choice.tabIndex = chosen ? 0 : -1;
    }
    const filtering = isFiltering(filter);
    setText(foldText, filterWords(filter));
    fold.dataset.active = String(filtering);
    setText(summary, summaryWords(passingCount(held, filter), held.length, filtering));
    // The toolbar's Filter button, as the ships' and planes' are: greyed while the layer is off, amber while set.
    const on = bus.latest("state")?.layers.hazards === true;
    toolButton.disabled = !on;
    toolButton.dataset.active = String(filtering);
    // Its row is shared with the Outbreaks button: the word stays "Filter" (amber says it is set), and
    // screen readers hear "Filter on".
    setText(toolText, "Filter");
    toolButton.setAttribute("aria-label", filtering ? "Filter on" : "Filter");
    const tip = on ? OPEN_TIP : OFF_TIP;
    if (toolButton.dataset.tip !== tip) setTip(toolButton, tip);
  }

  // ---------------------------------------------------------------- the setting

  bus.emit("hazard-filter:set", filter);
  watch("state", (state) => {
    const stored = cleanHazardFilter(state.settings.hazard_filter);
    // The first state brings what was saved; later, a change made elsewhere (another
    // window) is taken in, unless a change of this one is still waiting to be saved.
    if (started && (saveTimer !== 0 || performance.now() - changedAt < OWN_CHANGE_MS)) return;
    started = true;
    if (sameFilter(stored, filter)) return;
    filter = stored;
    bus.emit("hazard-filter:set", filter);
  });
  // The window closes (or reloads) within half a second of a change: the waiting save goes at once.
  window.addEventListener("pagehide", () => {
    if (saveTimer === 0) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    api.saveSettingsOnLeave({ hazard_filter: settingOf(filter) });
  });

  watch("state", render);
  watch("hazards", render);
  watch("hazard-filter:set", render);
}
