// The details panel in its Outbreaks form (docs/ARCHITECTURE.md, "Disease
// outbreaks"): every disease outbreak notice the engine holds, of every
// agency switched on (CDC, TravelHealthPro, WHO), the worldwide and regional
// ones too, one row each: the agency's own level (a chip in the colour of
// that level, its words in the tip and for screen readers; "Report", grey,
// for an agency that gives no levels), the agency's name and the notice's
// title in its words, where, and the date it was posted or last updated. A
// report of the same disease in the same country that another agency's
// notice leads on the map is folded under that row ("Also reported by"). Sorted by Newest or by Level (the setting `outbreak_sort`,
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
import { isHttps } from "../newslogic";
import {
  AGENCY_LEVELS, agencyRank, cardTarget, chipText, chipWords, citeLine, cleanOutbreakSort, dateWords, daysAgoWords, groupRows,
  listSummary, OUTBREAK_NOTE, OUTBREAK_SOURCES, outbreakTone, scopeWords, sortOutbreaks,
} from "../outbreaklogic";
import type { OutbreakRow } from "../outbreaklogic";
import type { Hazard, OutbreakNotice, OutbreakSort, SourceStatus } from "../protocol";
import { byId, el, watch } from "./kit";
import { setTip } from "./tooltip";

export { OUTBREAK_SOURCES };
/** A change of order is saved this long after the last one. */
const SAVE_AFTER_MS = 500;
/** The age words are written again this often while the list is open. */
const REFRESH_MS = 60_000;
const OPEN_TIP = "The list of disease outbreak notices from CDC, UK TravelHealthPro and WHO, newest or by level";
const OFF_TIP = "Switch on Hazards to see the disease outbreak notices";
const NO_SOURCE_TIP = "Switch on a source of disease outbreaks (Settings, Hazards) to see the outbreak notices";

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

  function rowOf({ notice, also }: OutbreakRow, now: number): HTMLLIElement {
    const item = el("li", "outbreak-item");
    const button = el("button", "outbreak-row");
    button.type = "button";
    button.dataset.id = notice.id;
    button.dataset.agency = notice.agency;
    button.dataset.placed = String(notice.symbols.length > 0);
    const chip = el("span", "outbreak-chip", chipText(notice));
    chip.dataset.level = String(outbreakTone(notice.agency, notice.level));
    chip.dataset.tip = chipWords(notice);
    // The agency's name, then the title in its own span (its words alone).
    const head = el("span", "outbreak-row-head");
    head.append(el("span", "outbreak-row-agency", notice.agency_name), " ", el("span", "outbreak-row-title", notice.title));
    const where = el("span", "outbreak-row-where", `${scopeWords(notice)} · ${dateWords(notice.time)}`);
    where.title = daysAgoWords(notice.time, now);
    button.append(chip, head, where);
    const others = [...new Set(also.map((one) => one.agency_name))];
    if (others.length) {
      button.dataset.also = also.map((one) => one.id).join(" ");
      button.append(el("span", "outbreak-row-also", `Also reported by ${others.join(", ")}`));
    }
    // WHO's terms: its article's address goes with what is shown of it (as words, never a link).
    const cite = citeLine([notice, ...also]);
    if (cite) button.append(el("span", "outbreak-row-cite", cite));
    button.setAttribute("aria-label", `${notice.agency_name}: ${notice.title}. ${chipWords(notice)}. ${scopeWords(notice)}. `
      + `Posted or updated ${dateWords(notice.time)}${notice.symbols.length ? "" : ". In the list only"}`
      + (others.length ? `. Also reported by ${others.join(", ")}` : "") + (cite ? `. ${cite}` : ""));
    item.append(button);
    return item;
  }

  function renderRows(): void {
    const brief = bus.latest("hazards");
    const rows = groupRows(sortOutbreaks(brief?.outbreaks ?? [], sort), brief?.hazards ?? []);
    const key = `${sort}|${rows.map(({ notice, also }) => `${notice.id}/${notice.level}/${notice.time}`
      + `/${notice.symbols.length}/${notice.title}/${notice.where}/${notice.cite}/${also.map((one) => one.id).join(",")}`)
      .join("|")}`;
    if (key === rowsKey) return;
    rowsKey = key;
    // The keyboard stays on the row it was on, if that row is still listed.
    const had = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
      ? document.activeElement.closest<HTMLElement>("[data-id]")?.dataset.id : undefined;
    const now = engineNow();
    list.replaceChildren(...rows.map((row) => rowOf(row, now)));
    if (had) list.querySelector<HTMLElement>(`[data-id="${CSS.escape(had)}"]`)?.focus();
  }

  function renderLegend(): void {
    const notices = bus.latest("hazards")?.outbreaks ?? [];
    // The agencies the window knows first, in their fixed order (CDC, the UK, WHO), whatever order the notices came in.
    const agencies = [...new Set(notices.map((notice) => notice.agency))]
      .sort((a, b) => (AGENCY_LEVELS[a] ? 0 : 1) - (AGENCY_LEVELS[b] ? 0 : 1) || agencyRank(a) - agencyRank(b));
    if (agencies.length === 0) agencies.push("cdc");
    const items: HTMLElement[] = [];
    const nameOf = (agency: string): string => AGENCY_LEVELS[agency]?.name
      ?? notices.find((notice) => notice.agency === agency)?.agency_name ?? agency.toUpperCase();
    for (const agency of agencies) {
      const known = AGENCY_LEVELS[agency];
      for (let level = known?.levels ?? 0; level >= 1; level--) {
        const row = el("li", "outbreak-legend-row");
        const chip = el("span", "outbreak-chip", `Level ${level}`);
        chip.dataset.level = String(outbreakTone(agency, level));
        row.append(chip, " ", el("span", "outbreak-legend-words", `${nameOf(agency)}: ${known!.words[level] ?? ""}`));
        items.push(row);
      }
    }
    // The agencies that give no levels: one grey line for all of them.
    const levelless = agencies.filter((agency) => AGENCY_LEVELS[agency]?.levels === 0).map(nameOf);
    if (levelless.length) {
      const row = el("li", "outbreak-legend-row");
      const chip = el("span", "outbreak-chip", "Report");
      chip.dataset.level = "0";
      const words = levelless.length === 1 ? `${levelless[0]} gives no levels: its reports are grey.`
        : `${levelless.slice(0, -1).join(", ")} and ${levelless.at(-1)} give no levels: their reports are grey.`;
      row.append(chip, " ", el("span", "outbreak-legend-words", words));
      items.push(row);
    }
    legend.replaceChildren(...items);
    // Who the notices come from, as each one says (CDC Travelers' Health, linked to its notices page), with the
    // licence a source states (the UK's Open Government Licence) and what WHO's extracts are for.
    credit.replaceChildren();
    const sources = bus.latest("state")?.sources ?? [];
    const credits = new Map<string, { link: string | null; licence: string | null; licenceLink: string | null;
      study: boolean }>();
    // In the agencies' fixed order (CDC, the UK, WHO), as the legend.
    for (const notice of [...notices].sort((a, b) => agencyRank(a.agency) - agencyRank(b.agency))) {
      if (!notice.credit || credits.has(notice.credit)) continue;
      const source = sources.find((one) => one.id === notice.source_id);
      const licenceLink = source?.licence_link;
      credits.set(notice.credit, {
        link: notice.credit_link, licence: source?.licence ?? null, licenceLink: isHttps(licenceLink) ? licenceLink : null,
        study: notice.agency === "who",
      });
    }
    if (credits.size === 0) {
      const source = outbreakSources(sources)[0];
      if (source?.credit) credits.set(source.credit, { link: source.link || null, licence: null, licenceLink: null, study: false });
    }
    if (credits.size) credit.append(credits.size === 1 ? "Source: " : "Sources: ");
    const linked = (words: string, link: string | null): Node | string => {
      if (!link) return words;
      // A link that opens outside the window: target=_blank is handed to the PC's own browser.
      const anchor = el("a", "", words);
      anchor.href = link;
      anchor.target = "_blank";
      anchor.rel = "noopener noreferrer";
      return anchor;
    };
    let first = true;
    for (const [words, one] of credits) {
      if (!first) credit.append("; ");
      first = false;
      credit.append(linked(words, one.link));
      if (one.licence) credit.append(", ", linked(one.licence, one.licenceLink));
      if (one.study) credit.append(" (extracts for private study)");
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
    // Its symbol's card; a notice behind a notice of its own agency there (CDC's Level 2 behind its Level 4): its own.
    const brief = bus.latest("hazards");
    const target = cardTarget(notice, brief?.hazards ?? [], brief?.outbreaks ?? []);
    bus.emit("hazard:select", { id: target.select, from: "list" });
    if (target.locate) bus.emit("hazard:locate", { id: target.locate });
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
