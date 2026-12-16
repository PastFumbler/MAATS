// The details panel in its Outbreaks form (docs/ARCHITECTURE.md, "Disease
// outbreaks"): every disease outbreak notice the engine holds, the worldwide
// and regional ones too, one row each: the agency's own level (a chip in the
// colour of that level, its words in the tip and for screen readers), the
// notice's title in the agency's words, where, and the date it was posted or
// last updated. Sorted by Newest or by Level (the setting `outbreak_sort`,
// saved half a second after a change). A row opens the notice's card (the
// hazard form, ui/hazardpanel.ts): a notice on the map at the symbol of its
// first country, and the map flies there; a notice in the list only, as it
// is. Under the rows, the agency's levels in its own words, who the notices
// come from, and a note.
//
// Opened by the Outbreaks button under the Hazards switch and by "See all
// outbreaks" on an outbreak's card. The filter's tick box for outbreaks hides
// their symbols, never a row of this list. Every word is plain text.

import { api } from "../api";
import { bus } from "../bus";
import { engineNow } from "../clock";
import { hazardSignSvg } from "../hazardglyphs";
import {
  AGENCY_LEVELS, chipWords, cleanOutbreakSort, dateWords, daysAgoWords, listSummary, OUTBREAK_NOTE, outbreakTone,
  scopeWords, sortOutbreaks,
} from "../outbreaklogic";
import type { Hazard, OutbreakNotice, OutbreakSort, SourceStatus } from "../protocol";
import { byId, el, watch } from "./kit";
import { setTip } from "./tooltip";

/** The sources whose notices this list shows (their status says "loading" or what went wrong). */
export const OUTBREAK_SOURCES: readonly string[] = ["cdc-notices", "fake-outbreaks"];
/** A change of order is saved this long after the last one. */
const SAVE_AFTER_MS = 500;
/** The age words are written again this often while the list is open. */
const REFRESH_MS = 60_000;
const OPEN_TIP = "The list of disease outbreak notices: CDC travel health notices, newest or by level";
const OFF_TIP = "Switch on Hazards to see the disease outbreak notices";
const NO_SOURCE_TIP = "Switch on CDC travel health notices (Settings, Hazards) to see the disease outbreak notices";

/** Closes the Outbreaks list, if it is open. True if it was. */
export function closeOutbreaks(): boolean {
  if (!bus.latest("outbreaks:open")) return false;
  bus.emit("outbreaks:open", null);
  return true;
}

const outbreakSources = (sources: readonly SourceStatus[]): SourceStatus[] =>
  sources.filter((source) => source.kind === "hazards" && OUTBREAK_SOURCES.includes(source.id));

/** The list's status line: how many, "Loading", or what is wrong with the source. */
export function statusLine(notices: readonly OutbreakNotice[], sources: readonly SourceStatus[],
  hazards: readonly Pick<Hazard, "id">[]): string {
  const ours = outbreakSources(sources).filter((source) => source.enabled !== false);
  if (ours.length === 0) return "No source of outbreak notices is switched on (Settings, Hazards).";
  const trouble = ours.find((source) => source.state === "error" || source.state === "stale");
  if (notices.length === 0 && ours.some((source) => source.state === "connecting")) return "Loading";
  const summary = listSummary(notices, hazards);
  return trouble && trouble.detail ? `${summary}. ${trouble.detail}` : summary;
}

export function initOutbreakPanel(): void {
  const toolButton = byId<HTMLButtonElement>("outbreaks-open");
  const form = byId("outbreaks-form");
  const summary = byId("outbreaks-summary");
  const sortGroup = byId("outbreaks-sort");
  const list = byId("outbreaks-list");
  const filtered = byId("outbreaks-filtered");
  const legend = byId("outbreaks-legend");
  const credit = byId("outbreaks-credit");
  const note = byId("outbreaks-note");
  const sign = byId("outbreaks-sign");
  sign.append(hazardSignSvg("outbreak"));
  note.textContent = OUTBREAK_NOTE;

  let shown = false;
  let sort: OutbreakSort = "newest";
  let saveTimer = 0;
  let changedAt = -Infinity;
  let refreshTimer = 0;
  let rowsKey = "";

  const setText = (node: HTMLElement, text: string): void => {
    if (node.textContent !== text) node.textContent = text;
  };

  // ---------------------------------------------------------------- the rows

  function rowOf(notice: OutbreakNotice, now: number): HTMLLIElement {
    const item = el("li", "outbreak-item");
    const button = el("button", "outbreak-row");
    button.type = "button";
    button.dataset.id = notice.id;
    button.dataset.placed = String(notice.symbols.length > 0);
    const chip = el("span", "outbreak-chip", `Level ${notice.level}`);
    chip.dataset.level = String(outbreakTone(notice.agency, notice.level));
    chip.dataset.tip = chipWords(notice);
    const head = el("span", "outbreak-row-title", notice.title);
    const where = el("span", "outbreak-row-where", `${scopeWords(notice)} · ${dateWords(notice.time)}`);
    where.title = daysAgoWords(notice.time, now);
    button.append(chip, head, where);
    button.setAttribute("aria-label", `${notice.title}. ${chipWords(notice)}. ${scopeWords(notice)}. `
      + `Posted or updated ${dateWords(notice.time)}${notice.symbols.length ? "" : ". In the list only"}`);
    item.append(button);
    return item;
  }

  function renderRows(): void {
    const notices = bus.latest("hazards")?.outbreaks ?? [];
    const ordered = sortOutbreaks(notices, sort);
    const key = `${sort}|${ordered.map((notice) => `${notice.id}/${notice.level}/${notice.time}/${notice.symbols.length}`
      + `/${notice.title}/${notice.where}`).join("|")}`;
    if (key === rowsKey) return;
    rowsKey = key;
    // The keyboard stays on the row it was on, if that row is still listed.
    const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>("[data-id]")?.dataset.id : undefined;
    const now = engineNow();
    list.replaceChildren(...ordered.map((notice) => rowOf(notice, now)));
    if (had) list.querySelector<HTMLElement>(`[data-id="${CSS.escape(had)}"]`)?.focus();
  }

  function renderLegend(): void {
    const notices = bus.latest("hazards")?.outbreaks ?? [];
    const agencies = [...new Set(notices.map((notice) => notice.agency))];
    if (agencies.length === 0) agencies.push("cdc");
    const items: HTMLElement[] = [];
    for (const agency of agencies) {
      const known = AGENCY_LEVELS[agency];
      const name = known?.name ?? notices.find((notice) => notice.agency === agency)?.agency_name ?? agency.toUpperCase();
      for (let level = known?.levels ?? 0; level >= 1; level--) {
        const row = el("li", "outbreak-legend-row");
        const chip = el("span", "outbreak-chip", `Level ${level}`);
        chip.dataset.level = String(outbreakTone(agency, level));
        row.append(chip, " ", el("span", "outbreak-legend-words", `${name}: ${known!.words[level] ?? ""}`));
        items.push(row);
      }
    }
    legend.replaceChildren(...items);
    // Who the notices come from, as each one says (CDC Travelers' Health, linked to its notices page).
    credit.replaceChildren();
    const credits = new Map<string, string | null>();
    for (const notice of notices) if (notice.credit && !credits.has(notice.credit)) credits.set(notice.credit, notice.credit_link);
    if (credits.size === 0) {
      const source = outbreakSources(bus.latest("state")?.sources ?? [])[0];
      if (source?.credit) credits.set(source.credit, source.link || null);
    }
    if (credits.size) credit.append("Source: ");
    let first = true;
    for (const [words, link] of credits) {
      if (!first) credit.append("; ");
      first = false;
      if (link) {
        // A link that opens outside the window: target=_blank is handed to the PC's own browser.
        const anchor = el("a", "", words);
        anchor.href = link;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        credit.append(anchor);
      } else credit.append(words);
    }
    credit.hidden = credits.size === 0;
  }

  function renderSort(): void {
    for (const choice of sortGroup.querySelectorAll<HTMLElement>("[data-sort]")) {
      const chosen = choice.dataset.sort === sort;
      choice.setAttribute("aria-checked", String(chosen));
      choice.tabIndex = chosen ? 0 : -1;
    }
  }

  function render(): void {
    const state = bus.latest("state");
    const on = state?.layers.hazards === true;
    const sources = outbreakSources(state?.sources ?? []);
    const any = sources.some((source) => source.enabled !== false);
    toolButton.disabled = !on || !any;
    const tip = !on ? OFF_TIP : !any ? NO_SOURCE_TIP : OPEN_TIP;
    if (toolButton.dataset.tip !== tip) setTip(toolButton, tip);
    toolButton.setAttribute("aria-expanded", String(shown));
    if (!shown) return;
    const notices = bus.latest("hazards")?.outbreaks ?? [];
    setText(summary, statusLine(notices, state?.sources ?? [], bus.latest("hazards")?.hazards ?? []));
    const hidden = (bus.latest("hazard-filter:set")?.kindsOff ?? []).includes("outbreak");
    filtered.hidden = !hidden;
    renderSort();
    renderRows();
    renderLegend();
  }

  // ---------------------------------------------------------------- open and close

  function open(focusId: string | null, byKeyboard: boolean): void {
    // It takes the panel from the camera, the race, the hazard, the place, the country or the satellite card on show.
    for (const other of ["camera:select", "race:select", "hazard:select", "infra:select", "country:select",
      "space:select"] as const) {
      if (bus.latest(other)) bus.emit(other, null);
    }
    const was = shown;
    shown = true;
    rowsKey = "";
    if (!was) form.scrollTop = 0;
    clearInterval(refreshTimer);
    refreshTimer = window.setInterval(() => { rowsKey = ""; render(); }, REFRESH_MS);
    render();
    const row = focusId ? list.querySelector<HTMLElement>(`[data-id="${CSS.escape(focusId)}"]`) : null;
    if (row) {
      row.scrollIntoView({ block: "nearest" });
      if (byKeyboard) row.focus();
    } else if (byKeyboard) {
      sortGroup.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    }
  }

  function close(): void {
    shown = false;
    clearInterval(refreshTimer);
    toolButton.setAttribute("aria-expanded", "false");
  }

  let openByKeyboard = false;
  watch("outbreaks:open", (selection) => {
    if (selection) open(selection.id, openByKeyboard);
    else close();
    openByKeyboard = false;
  });
  for (const other of ["camera:select", "race:select", "hazard:select", "infra:select", "country:select",
    "space:select"] as const) {
    bus.on(other, (selection) => { if (selection && shown) closeOutbreaks(); });
  }
  toolButton.addEventListener("click", (event) => {
    if (shown) {
      closeOutbreaks();
      return;
    }
    openByKeyboard = event.detail === 0;
    bus.emit("outbreaks:open", { id: null });
  });
  byId("outbreaks-close").addEventListener("click", closeOutbreaks);

  // A row: the notice's card. On the map: its first country's symbol, and the map flies there.
  list.addEventListener("click", (event) => {
    const id = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-id]")?.dataset.id : undefined;
    const notice = id ? bus.latest("hazards")?.outbreaks.find((one) => one.id === id) : undefined;
    if (!notice) return;
    const byKeyboard = event.detail === 0;
    const symbol = notice.symbols.find((symbolId) => bus.latest("hazards")?.hazards.some((one) => one.id === symbolId));
    if (symbol) {
      bus.emit("hazard:select", { id: symbol, from: "list" });
      bus.emit("hazard:locate", { id: symbol });
    } else bus.emit("hazard:select", { id: notice.id, from: "list" });
    // Opened with the keyboard: the card's "See all outbreaks" takes it, so its place (and the way back) is not lost.
    if (byKeyboard) requestAnimationFrame(() => byId("hazard-outbreaks").focus());
  });

  // ---------------------------------------------------------------- the order, and the setting

  function setSort(next: OutbreakSort): void {
    if (next === sort) return;
    sort = next;
    changedAt = performance.now();
    rowsKey = "";
    render();
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      bus.emit("settings:set", { outbreak_sort: sort });
    }, SAVE_AFTER_MS);
  }
  sortGroup.addEventListener("click", (event) => {
    const choice = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-sort]") : null;
    if (choice) setSort(cleanOutbreakSort(choice.dataset.sort));
  });
  // Left and Right (Up and Down) move the choice, as in any group of radio buttons.
  sortGroup.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next: OutbreakSort = step > 0 ? "level" : "newest";
    setSort(next);
    sortGroup.querySelector<HTMLElement>(`[data-sort="${next}"]`)?.focus();
  });
  watch("state", (state) => {
    // A change made elsewhere (another window) is taken in, unless one of this window's is still waiting to be saved.
    if (saveTimer !== 0 || performance.now() - changedAt < 3000) return;
    const stored = cleanOutbreakSort(state.settings.outbreak_sort);
    if (stored !== sort) {
      sort = stored;
      rowsKey = "";
    }
  });
  // The window closes (or reloads) within half a second of a change: the waiting save goes at once.
  window.addEventListener("pagehide", () => {
    if (saveTimer === 0) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    api.saveSettingsOnLeave({ outbreak_sort: sort });
  });

  watch("state", render);
  bus.on("hazards", render);
  bus.on("hazard-filter:set", render);
  // The layer switched off: the list closes with it.
  watch("state", (state) => { if (state.layers.hazards !== true && shown) closeOutbreaks(); });
}
