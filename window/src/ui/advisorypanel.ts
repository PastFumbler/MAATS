// The Travel advice panel (docs/ARCHITECTURE.md, "Travel advice"): over the top
// right of the map while the layer "advisories" is on (the key V, its switch in
// the left toolbar, ui/layers.ts, or the one in Settings, Display). One row per country; under its name, each
// government's advice on a line of its own: that government's level in its own
// words, the date it last changed it, and a button that opens its own page.
// Never one number for two governments: each column is sorted and filtered on
// its own scale only (advisorylogic.ts).
//
// It folds to its head line (the layer stays on, so a rise still flashes the
// alert banner); its cross switches the layer off. The sort and the filter
// are kept in the setting `advisory_view`. Every word of the advice came from
// a feed: plain text only.
//
// Under the governments' lines, a country may have a group "For ships and
// planes": counts of official notices (EASA's bulletins, the FAA's
// prohibitions and notices, NGA's warnings and UKMTO's reports near it), each
// with its source's own page where there is one. Never a level, never in the
// head line, the sort or the filters (docs/ARCHITECTURE.md, "For ships and planes").

import {
  ADVISORIES_WORDS, changedWords, cleanAdvisoryView, govName, LOADING_WORDS, minWords, noColumnWords, noticeLines, NOTICES_HEAD,
  NOTICES_LINE, notesWords, partWords, sameAdvisoryView, stateWords, summaryWords, TOP_LEVEL, viewRows,
} from "../advisorylogic";
import { api } from "../api";
import { bus } from "../bus";
import { ADVISORY_GOVS } from "../protocol";
import type { AdvisoryGov, AdvisoryLevel, AdvisoryRow, AdvisorySort, AdvisoryView, SourceStatus } from "../protocol";
import { byId, el, icon, watch } from "./kit";
import { toggleLayer } from "./layers";
import { slidePanel } from "./slide";
import { setTip } from "./tooltip";

/** How long a row chosen on the alert banner stays lit. */
const LIT_MS = 6000;
/** Typing in the find box waits this long before the list is drawn again. */
const FIND_WAIT_MS = 120;
/** A change of the sort or a filter is saved this long after the last one (as the hazard filter's). */
const SAVE_AFTER_MS = 500;
/** For this long after a change here, a state still on its way from before it cannot undo it. */
const OWN_CHANGE_MS = 3000;

/** The key V, and the switch in Settings (the left toolbar's is ui/layers.ts): the layer, and with it the panel, on or off. */
export function toggleAdvisories(): void {
  toggleLayer("advisories");
}

let foldImpl: () => boolean = () => false;

/** Esc while the keyboard is in the panel: it folds (the layer stays on). True when it did. */
export function foldAdvisories(): boolean {
  return foldImpl();
}

export function initAdvisoryPanel(): void {
  const panel = byId("advisories");
  const summary = byId("advisories-summary");
  const what = byId("advisories-what");
  const notesFold = byId<HTMLDetailsElement>("advisories-notices");
  const notesLine = byId("advisories-notices-line");
  const notesMore = byId("advisories-notices-more");
  const fold = byId<HTMLButtonElement>("advisories-fold");
  const close = byId<HTMLButtonElement>("advisories-close");
  const body = byId("advisories-body");
  const find = byId<HTMLInputElement>("advisories-find");
  const sortBox = byId<HTMLSelectElement>("advisories-sort");
  const list = byId<HTMLUListElement>("advisories-rows");
  const empty = byId("advisories-empty");
  const credit = byId("advisories-credit");
  const mins = Object.fromEntries(ADVISORY_GOVS.map((gov) => [gov, byId<HTMLSelectElement>(`advisories-min-${gov}`)])) as
    Record<AdvisoryGov, HTMLSelectElement>;
  // The switch in Settings, Display.
  const flip = byId<HTMLButtonElement>("settings-advisories-switch");
  const flipState = byId("settings-advisories-state");
  byId("settings-advisories-words").textContent =
    `${ADVISORIES_WORDS} The US State Department's, Canada's and the UK's, side by side.`;
  what.textContent = ADVISORIES_WORDS;

  let view: AdvisoryView = {};
  let folded = false;
  let drawn = "";
  let findTimer = 0;
  let litTimer = 0;
  /** The country chosen on the alert banner, lit for a moment (kept across a redraw of the list). */
  let litKey: string | null = null;
  let saveTimer = 0;
  let started = false;
  /** When the sort or a filter was last changed here (performance.now()). */
  let changedAt = -Infinity;

  const on = (): boolean => bus.latest("state")?.layers.advisories === true;
  const brief = () => bus.latest("advisories") ?? { rev: 0, govs: [], rows: [], alerts: [] };
  const sources = (): SourceStatus[] => bus.latest("state")?.sources.filter((source) => source.kind === "advisories") ?? [];

  /** The choices of the filters, one per government, in its own words (they come with the engine's first answer). */
  function fillChoices(): void {
    const govs = brief().govs;
    for (const gov of ADVISORY_GOVS) {
      const box = mins[gov];
      const key = `${govName(govs, gov)}|${govs.find((one) => one.id === gov)?.levels.join("|") ?? ""}`;
      if (box.dataset.filled !== key) {
        box.dataset.filled = key;
        box.replaceChildren(...([1, 2, 3, 4] as AdvisoryLevel[]).map((level) => {
          const option = el("option", "", minWords(govs, gov, level));
          option.value = String(level);
          return option;
        }));
        box.setAttribute("aria-label", `${govName(govs, gov)}: show only countries at this level of its own scale or higher`);
        const label = box.parentElement?.querySelector(".advisories-gov");
        if (label) label.textContent = govName(govs, gov);
      }
      box.value = String(view.min?.[gov] ?? 1);
    }
    for (const option of sortBox.options) {
      if ((ADVISORY_GOVS as readonly string[]).includes(option.value)) {
        option.textContent = `${govName(govs, option.value as AdvisoryGov)} level`;
      }
    }
    sortBox.value = view.sort ?? "name";
  }

  /** One government's line under a country: its level's step, its words, its date, its page. */
  function lineOf(row: AdvisoryRow, gov: AdvisoryGov): HTMLElement {
    const column = row.advice[gov];
    const line = el("div", "advisory-line");
    line.dataset.gov = gov;
    const name = el("span", "advisory-gov", govName(brief().govs, gov));
    if (!column) {
      line.dataset.level = "0";
      line.append(name, el("span", "advisory-words advisory-none", noColumnWords(brief().govs, gov)));
      return line;
    }
    line.dataset.level = String(column.level);
    const step = el("span", "advisory-step");
    step.setAttribute("aria-hidden", "true");
    line.append(step, name, el("span", "advisory-words", column.words), el("span", "advisory-date", changedWords(column)));
    if (column.page) {
      const open = el("button", "advisory-page");
      open.type = "button";
      open.dataset.gov = gov;
      open.dataset.key = row.key;
      open.append(icon("open"));
      open.setAttribute("aria-label", `Open the ${govName(brief().govs, gov)} government's page on ${row.name}`);
      setTip(open, `Open the ${govName(brief().govs, gov)} government's own page on ${row.name}`);
      line.append(open);
    }
    if (column.note) line.title = column.note;
    if (column.parts.length) {
      const parts = el("ul", "advisory-parts");
      parts.append(...column.parts.map((part) => el("li", "", partWords(part))));
      line.append(parts);
    }
    return line;
  }

  /** The row's group for ships and planes, or null when it has none (nothing is shown in its place). */
  function noticesOf(row: AdvisoryRow): HTMLElement | null {
    const lines = noticeLines(row.notices, brief().notices);
    if (!lines.length) return null;
    const group = el("div", "advisory-notices");
    group.dataset.group = "notices";
    const list = el("ul");
    list.setAttribute("aria-label", `${NOTICES_HEAD}: official notices about ${row.name}`);
    list.append(...lines.map((line) => {
      const item = el("li", "advisory-notice");
      item.dataset.kind = line.kind;
      const words = el("span", "advisory-notice-words", line.words);
      setTip(words, line.tip);
      item.append(words);
      if (line.page) {
        const open = el("button", "advisory-notice-page");
        open.type = "button";
        open.dataset.kind = line.kind;
        open.dataset.key = row.key;
        open.append(icon("open"));
        const whose = line.words.split(":")[0];
        open.setAttribute("aria-label", `Open ${whose}'s own page (${row.name})`);
        setTip(open, `Open ${whose}'s own page`);
        item.append(open);
      }
      return item;
    }));
    group.append(el("span", "advisory-notices-head", NOTICES_HEAD), list);
    return group;
  }

  function render(): void {
    const shown = on();
    // It slides in from the right, its own side of the map, and back out (ui/slide.ts); its rows go once it
    // has gone.
    slidePanel(panel, shown, { side: "right", clip: true, closed: () => { if (!on()) list.replaceChildren(); } });
    setSwitch(shown);
    const now = brief();
    flipState.textContent = stateWords(shown, now, sources());
    if (!shown) {
      drawn = "";
      return;
    }
    panel.dataset.folded = String(folded);
    body.hidden = folded;
    fold.setAttribute("aria-expanded", String(!folded));
    fold.setAttribute("aria-label", folded ? "Unfold the travel advice" : "Fold the travel advice to its head");
    setTip(fold, folded ? "Unfold" : "Fold (Travel advice stays on, and a rise to \"do not travel\" still flashes)");
    fillChoices();
    const rows = viewRows(now.rows, view, find.value);
    summary.textContent = now.rows.length ? summaryWords(now.rows, now.govs, rows.length) : stateWords(true, now, sources());
    // One line above the rows; the rest folds out under it (so that a short window keeps room for the list).
    const notes = now.notices ? notesWords(now.notices) : "";
    if (notesLine.textContent !== NOTICES_LINE) notesLine.textContent = NOTICES_LINE;
    if (notesMore.textContent !== notes) notesMore.textContent = notes;
    if (!notesLine.dataset.tip) setTip(notesLine, `${NOTICES_LINE} Show what is counted, how far, and any source's trouble.`);
    notesFold.hidden = !now.notices;
    const key = JSON.stringify([now.rev, view, find.value, now.govs.map((gov) => gov.name)]);
    if (key !== drawn) {
      drawn = key;
      list.replaceChildren(...rows.map((row) => {
        const item = el("li", "advisory-row");
        item.dataset.key = row.key;
        if (row.key === litKey) item.dataset.lit = "true";
        const top = ADVISORY_GOVS.some((gov) => row.advice[gov]?.level === TOP_LEVEL);
        item.dataset.top = String(top);
        item.append(el("h3", "advisory-name", row.name), ...ADVISORY_GOVS.map((gov) => lineOf(row, gov)));
        const notices = noticesOf(row);
        if (notices) item.append(notices);
        return item;
      }));
    }
    empty.hidden = rows.length > 0;
    empty.textContent = now.rows.length ? "No country matches the filter." : LOADING_WORDS;
    const usedNotices = (now.notices?.sources ?? []).filter((source) => source[2] !== "off").map((source) => source[1]);
    credit.textContent = now.govs.length
      ? `Sources: ${now.govs.map((gov) => gov.source || gov.name).join("; ")}. Each government's levels are its own.`
        + (usedNotices.length ? ` ${NOTICES_HEAD}: ${usedNotices.join(", ")}.` : "")
      : "";
  }

  function setSwitch(shown: boolean): void {
    if (flip.getAttribute("aria-checked") !== String(shown)) flip.setAttribute("aria-checked", String(shown));
    const word = flip.querySelector(".switch-word");
    if (word && word.textContent !== (shown ? "On" : "Off")) word.textContent = shown ? "On" : "Off";
  }

  /** A new view: shown at once, saved a moment later; a state from before it cannot undo it meanwhile. */
  function save(next: AdvisoryView): void {
    view = next;
    changedAt = performance.now();
    drawn = "";
    render();
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flush, SAVE_AFTER_MS);
  }

  function flush(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    bus.emit("settings:set", { advisory_view: view });
  }

  sortBox.addEventListener("change", () => save({ ...view, sort: sortBox.value as AdvisorySort }));
  for (const gov of ADVISORY_GOVS) {
    mins[gov].addEventListener("change", () => {
      const level = Number(mins[gov].value) as AdvisoryLevel;
      const min = { ...view.min };
      if (level > 1) min[gov] = level;
      else delete min[gov];
      const next: AdvisoryView = { ...view, min };
      if (!Object.keys(min).length) delete next.min;
      save(next);
    });
  }
  find.addEventListener("input", () => {
    clearTimeout(findTimer);
    findTimer = window.setTimeout(render, FIND_WAIT_MS);
  });
  // Esc in the find box with words in it empties it, and does nothing else; in an empty find box or on a
  // choice box (where the shortcuts do not listen: it is typing) it folds the panel, as anywhere else in it.
  panel.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !(event.target === find || event.target instanceof HTMLSelectElement)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.target === find && find.value) {
      find.value = "";
      render();
    } else foldImpl();
  });
  fold.addEventListener("click", () => {
    folded = !folded;
    render();
  });
  close.addEventListener("click", () => toggleLayer("advisories"));
  flip.addEventListener("click", () => toggleLayer("advisories"));
  list.addEventListener("click", (event) => {
    const open = event.target instanceof Element ? event.target.closest<HTMLElement>(".advisory-page") : null;
    if (open?.dataset.gov && open.dataset.key) {
      api.openAdvisory(open.dataset.gov, open.dataset.key).catch((error) => console.warn("could not open the page", error));
    }
    // A notice's source page: through the engine too ("<kind>:<KEY>"), never from the page.
    const notice = event.target instanceof Element ? event.target.closest<HTMLElement>(".advisory-notice-page") : null;
    if (notice?.dataset.kind && notice.dataset.key) {
      api.openAdvisory(notice.dataset.kind, notice.dataset.key)
        .catch((error) => console.warn("could not open the page", error));
    }
  });
  foldImpl = () => {
    if (panel.hidden || folded || !panel.contains(document.activeElement)) return false;
    folded = true;
    render();
    fold.focus();
    return true;
  };

  // A rise on the alert banner: the panel unfolds on that country, which is lit for a moment.
  bus.on("advisory:select", ({ key }) => {
    if (!on()) return;
    folded = false;
    if (find.value) find.value = "";
    // A filter that would hide the country is let go (and saved so: the panel shows what it says).
    if (view.min) {
      const { min: _left, ...rest } = view;
      save(rest);
    }
    litKey = key;
    drawn = "";
    render();
    clearTimeout(litTimer);
    litTimer = window.setTimeout(() => {
      litKey = null;
      for (const lit of list.querySelectorAll<HTMLElement>("[data-lit]")) delete lit.dataset.lit;
    }, LIT_MS);
    list.querySelector<HTMLElement>(`li[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: "nearest" });
  });

  watch("state", (state) => {
    // The first state brings what was saved; later, a change made elsewhere (another window) is taken
    // in, unless a change of this one is waiting to be saved or was made a moment ago: a state that
    // left the engine before the save answered still carries the view from before it.
    const own = started && (saveTimer !== 0 || performance.now() - changedAt < OWN_CHANGE_MS);
    started = true;
    const kept = cleanAdvisoryView(state.settings.advisory_view);
    if (!own && !sameAdvisoryView(kept, view)) {
      view = kept;
      drawn = "";
    }
    render();
  });
  // The window closes (or reloads) just after a change: the waiting save goes at once.
  window.addEventListener("pagehide", () => {
    if (saveTimer === 0) return;
    clearTimeout(saveTimer);
    saveTimer = 0;
    api.saveSettingsOnLeave({ advisory_view: view });
  });
  bus.on("advisories", render);
  render();
}
