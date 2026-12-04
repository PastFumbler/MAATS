// The Map library, in the Settings panel's Data tab (docs/ARCHITECTURE.md,
// "Map library"): the maps of the engine's catalogue with their sizes,
// licences and credits, one button each (Download, or Installed · Remove),
// a progress bar with the bytes, the speed, the time left and the step in
// words, Cancel, and the questions asked inside the row (never a browser
// dialog). The words and checks are in maplibrarylogic.ts.
//
// - Nothing downloads unless the user presses Download; one map at a time.
// - The download is the engine's: it carries on while Settings is closed and
//   shows again when the Data tab is opened. The page asks how it is getting
//   on once a second, only while it runs and the Data tab is in front.
// - A map installed or removed is taken by the map at once, through the
//   engine's "packs" message (net.ts, map.ts): no restart.
//
// Every word is put in as plain text, including the engine's.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import {
  barLabel, barValueWords, buttonWords, cancelLabel, cancelQuestion, cleanMapJobAnswer, cleanMaps, creditWords,
  endWords, GROUP_ORDER, isOnlyStreetMap, isOnlyTerrainMap, LANDSCAPE_GROUP_WORDS, LATER_REMOVE_WORDS, LATER_WORDS,
  linkLabel, MAP_JOB_ASK_MS, otherWords, progressWords, publisherWords, RECOMMENDED_WORDS, removeQuestion, rowSize,
  ruleWords, sharpWords, STREET_GROUP_WORDS, topWords, useWords,
} from "../maplibrarylogic";
import type { MapJob, MapRow, MapsAnswer, Pack } from "../protocol";
import { SAID_FOR_MS } from "../settingslogic";
import { byId, el, icon } from "./kit";

const NO_ENGINE = "Could not reach the engine. Nothing was changed.";

/** What settings.ts tells the library. */
export interface MapLibrary {
  /** The Data tab came to the front (or the panel opened on it). */
  shown(): void;
  /** The Data tab is no longer in front, or the panel closed. */
  left(): void;
  /** The state changed (every status message): the rows follow a change of the packs. */
  stateChanged(): void;
}

interface RowUi {
  li: HTMLLIElement;
  name: HTMLElement;
  tag: HTMLElement;
  size: HTMLElement;
  about: HTMLElement;
  sharp: HTMLElement;
  credit: HTMLElement;
  link: HTMLButtonElement;
  linkWords: HTMLElement;
  get: HTMLButtonElement;
  use: HTMLElement;
  progress: HTMLElement;
  bar: HTMLProgressElement;
  words: HTMLElement;
  step: HTMLElement;
  cancel: HTMLButtonElement;
  confirm: HTMLElement;
  ask: HTMLElement;
  yes: HTMLButtonElement;
  no: HTMLButtonElement;
  said: HTMLElement;
}

function refusalWords(error: unknown): string {
  if (error instanceof EngineSaid) return error.sentence ?? `The engine refused this (${error.status}).`;
  return NO_ENGINE;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function setLabel(node: HTMLElement, label: string): void {
  if (node.getAttribute("aria-label") !== label) node.setAttribute("aria-label", label);
}

/** Hidden, or inside something hidden, or a disabled button: focus cannot stay there. */
function cannotHoldFocus(node: HTMLElement): boolean {
  return !node.isConnected || node.closest("[hidden]") !== null || (node instanceof HTMLButtonElement && node.disabled);
}

function button(className: string, words: string): HTMLButtonElement {
  const made = el("button", `settings-button ${className}`, words);
  made.type = "button";
  return made;
}

/** The packs' names and sizes: when they change, the rows are asked for again. */
function packsKey(packs: readonly Pack[] | undefined): string {
  return (packs ?? []).map((pack) => `${pack.file}:${pack.bytes}`).join("|");
}

export function initMapLibrary(isFront: () => boolean): MapLibrary {
  const top = byId("maps-top");
  const rule = byId("maps-rule");
  const problem = byId("maps-problem");
  // One list per group: the street maps, then the landscape (terrain) maps.
  const lists: Record<(typeof GROUP_ORDER)[number], HTMLElement> = {
    street: byId("maps-list"), landscape: byId("maps-landscape-list"),
  };
  const others = byId("maps-others");
  byId("maps-later").textContent = LATER_WORDS;
  byId("maps-street-note").textContent = STREET_GROUP_WORDS;
  byId("maps-landscape-note").textContent = LANDSCAPE_GROUP_WORDS;

  let answer: MapsAnswer | null = null;
  let job: MapJob | null = null;
  let timer = 0;
  let asked = 0;
  /** The download whose end has been said in its row (by its start time). */
  let endSaid: number | null = null;
  /** The row whose question is open, and which question. */
  let confirming: { id: string; what: "cancel" | "remove" } | null = null;
  /** What each row last said, kept over re-renders. */
  const said = new Map<string, { words: string; refused: boolean }>();
  const busy = new Set<string>();
  const rows = new Map<string, RowUi>();
  let packsSeen = packsKey(bus.latest("state")?.packs);
  const saidTimers = new Map<string, number>();

  function say(id: string, words: string, refused = false, forMs = 0): void {
    clearTimeout(saidTimers.get(id));
    said.set(id, { words, refused });
    if (forMs > 0) {
      saidTimers.set(id, window.setTimeout(() => {
        if (said.get(id)?.words === words) said.delete(id);
        render();
      }, forMs));
    }
  }

  function makeRow(row: MapRow): RowUi {
    const li = el("li", "map-row");
    li.dataset.map = row.id;
    const head = el("div", "map-head");
    const name = el("span", "map-name");
    const tag = el("span", "map-tag");
    tag.hidden = true;
    const size = el("span", "map-size");
    head.append(name, tag, size);
    const about = el("p", "map-about");
    const sharp = el("p", "map-sharp");
    const creditLine = el("div", "map-credit-line");
    const credit = el("span", "map-credit");
    // It reads as a link: the engine opens the publisher's page in the PC's browser.
    const link = el("button", "link-button map-link");
    link.type = "button";
    const linkWords = el("span");
    link.append(icon("open"), linkWords);
    creditLine.append(credit, link);
    const actions = el("div", "map-actions");
    const get = button("map-get", "");
    const use = el("span", "map-use");
    actions.append(get, use);
    const progress = el("div", "map-progress");
    const bar = el("progress", "map-bar");
    bar.max = 1;
    bar.value = 0;
    const step = el("p", "map-step");
    const words = el("p", "map-words");
    const cancel = button("map-cancel", "Cancel");
    progress.append(bar, step, words, cancel);
    progress.hidden = true;
    const confirm = el("div", "map-confirm");
    confirm.setAttribute("role", "group");
    const ask = el("p", "map-ask");
    // The question names the group, for a screen reader.
    ask.id = `map-ask-${row.id}`;
    confirm.setAttribute("aria-labelledby", ask.id);
    const yes = button("map-yes", "");
    const no = button("map-no", "");
    confirm.append(ask, yes, no);
    confirm.hidden = true;
    const saidLine = el("p", "map-said");
    saidLine.setAttribute("role", "status");
    li.append(head, about, sharp, creditLine, actions, progress, confirm, saidLine);
    const ui: RowUi = { li, name, tag, size, about, sharp, credit, link, linkWords, get, use, progress, bar, words, step, cancel,
      confirm, ask, yes, no, said: saidLine };
    link.addEventListener("click", () => openPublisher(row.id));
    get.addEventListener("click", () => pressed(row.id));
    cancel.addEventListener("click", () => {
      confirming = { id: row.id, what: "cancel" };
      render();
      ui.no.focus();
    });
    yes.addEventListener("click", () => confirmed(row.id));
    no.addEventListener("click", () => {
      const what = confirming?.what;
      confirming = null;
      render();
      (what === "cancel" ? ui.cancel : ui.get).focus();
    });
    return ui;
  }

  /**
   * The button in a row that last held the keyboard focus. When that button
   * is hidden or disabled by what the row does next (Download hides it, the
   * download's end hides Cancel), the focus goes to the row's button that is
   * there now, instead of falling to the page.
   */
  let focusWas: { id: string; node: HTMLElement } | null = null;

  function noteFocus(): void {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || active === document.body) return;
    const id = [...rows].find(([, ui]) => ui.li.contains(active))?.[0];
    focusWas = id !== undefined ? { id, node: active } : null;
  }

  function mendFocus(): void {
    if (!focusWas) return;
    const ui = rows.get(focusWas.id);
    if (!ui) {
      focusWas = null;
      return;
    }
    if (!cannotHoldFocus(focusWas.node)) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && active !== focusWas.node) {
      focusWas = null;                     // the user has moved on
      return;
    }
    const next = [ui.cancel, ui.get].find((one) => !cannotHoldFocus(one));
    if (!next) return;                     // nothing to hold it yet (a press waits for the engine): asked again next time
    next.focus();
    focusWas = { id: focusWas.id, node: next };
  }

  function render(): void {
    if (!answer) return;
    noteFocus();
    setText(top, topWords(answer));
    setText(rule, ruleWords(answer.spare));
    const running = job?.state === "running" ? job : null;
    const wanted = answer.maps.filter((row) => (GROUP_ORDER as readonly string[]).includes(row.group));
    for (const [id, ui] of rows) {
      if (!wanted.some((row) => row.id === id)) {
        ui.li.remove();
        rows.delete(id);
      }
    }
    for (const group of GROUP_ORDER) {
      const list = lists[group];
      wanted.filter((row) => row.group === group).forEach((row, at) => {
        let ui = rows.get(row.id);
        if (!ui) {
          ui = makeRow(row);
          rows.set(row.id, ui);
        }
        if (list.children[at] !== ui.li) list.insertBefore(ui.li, list.children[at] ?? null);
        fillRow(ui, row, running?.id === row.id ? running : null);
      });
    }
    const lines = answer.others.map(otherWords);
    others.replaceChildren(...lines.map((line) => el("li", "", line)));
    others.hidden = lines.length === 0;
    mendFocus();
  }

  function fillRow(ui: RowUi, row: MapRow, running: MapJob | null): void {
    setText(ui.name, row.name);
    setText(ui.tag, row.recommended ? RECOMMENDED_WORDS : "");
    ui.tag.hidden = !row.recommended;
    setText(ui.size, rowSize(row));
    setText(ui.about, row.about);
    setText(ui.sharp, sharpWords(row));
    setText(ui.credit, creditWords(row));
    setText(ui.linkWords, publisherWords(row));
    // Every row has the same words on these: their names say which map.
    setLabel(ui.link, linkLabel(row));
    setLabel(ui.bar, barLabel(row.name));
    setLabel(ui.cancel, cancelLabel(row.name));
    ui.li.dataset.state = running ? "downloading" : row.state;
    const words = buttonWords(row);
    setText(ui.get, words.words);
    ui.get.dataset.remove = String(words.remove);
    ui.get.disabled = words.disabled || busy.has(row.id);
    ui.get.hidden = running !== null;
    const use = useWords(row);
    setText(ui.use, use);
    ui.use.hidden = !use;
    ui.use.classList.toggle("is-lit", row.in_use);
    // While it downloads: the bar, the bytes, the speed, the time left and the step.
    ui.progress.hidden = running === null;
    if (running) {
      ui.bar.max = Math.max(1, running.total);
      ui.bar.value = Math.min(running.done, ui.bar.max);
      setText(ui.step, running.step ? `${running.step}…` : "");
      setText(ui.words, progressWords(running));
      const valueWords = barValueWords(running);
      if (ui.bar.getAttribute("aria-valuetext") !== valueWords) ui.bar.setAttribute("aria-valuetext", valueWords);
      ui.cancel.disabled = busy.has(row.id);
    }
    // The question asked inside the row.
    const asking = confirming?.id === row.id ? confirming.what : null;
    const askingNow = asking === "cancel" ? running !== null : asking === "remove" ? row.state === "installed" : false;
    if (asking && !askingNow) confirming = null;
    ui.confirm.hidden = !askingNow;
    if (askingNow && asking === "cancel") {
      setText(ui.ask, cancelQuestion(running));
      setText(ui.yes, "Cancel download");
      setText(ui.no, "Keep going");
    } else if (askingNow && asking === "remove") {
      setText(ui.ask, removeQuestion(row, answer !== null && isOnlyStreetMap(answer, row),
        answer !== null && isOnlyTerrainMap(answer, row)));
      setText(ui.yes, "Remove");
      setText(ui.no, "Keep");
    }
    if (askingNow) {
      ui.cancel.hidden = asking === "cancel";
      ui.get.hidden = ui.get.hidden || asking === "remove";
    } else {
      ui.cancel.hidden = false;
    }
    ui.yes.disabled = busy.has(row.id);
    const line = said.get(row.id);
    setText(ui.said, line?.words ?? "");
    ui.said.classList.toggle("is-refused", line?.refused === true);
  }

  // ------------------------------------------------------------ asking the engine

  function stopAsking(): void {
    clearTimeout(timer);
    timer = 0;
  }

  function askLater(): void {
    stopAsking();
    if (isFront() && job?.state === "running") timer = window.setTimeout(() => void loadJob(), MAP_JOB_ASK_MS);
  }

  /** Says, once, how the last download ended, in its row. */
  function sayEnd(): void {
    if (!job || job.state === "running" || endSaid === job.started || !answer) return;
    endSaid = job.started;
    const row = answer.maps.find((one) => one.id === job!.id);
    const end = endWords(job, row);
    if (end.words) say(job.id, end.words, end.refused);
  }

  /** Tells the toolbar's Maps button what the engine said of the download (ui/mapsbutton.ts). */
  function heard(): void {
    bus.emit("maps:job", job);
  }

  async function loadMaps(): Promise<void> {
    const mine = ++asked;
    try {
      const fresh = cleanMaps(await api.getMaps());
      if (mine !== asked) return;
      if (!fresh) {
        setText(problem, "The engine's answer could not be read.");
        return;
      }
      setText(problem, "");
      answer = fresh;
      const known = job;
      // The newer of the two: a job just started may not be in an answer asked before it.
      if (!known || fresh.job === null || fresh.job.started >= known.started) job = fresh.job ?? known;
      heard();
    } catch (error) {
      if (mine === asked) setText(problem, `The maps could not be read. ${refusalWords(error)}`);
      return;
    }
    sayEnd();
    render();
    askLater();
  }

  async function loadJob(): Promise<void> {
    stopAsking();
    const was = job;
    try {
      const fresh = cleanMapJobAnswer(await api.getMapJob());
      if (fresh) job = fresh;
      heard();
    } catch {
      // An engine that cannot say: the row stays as it was, and is asked again.
    }
    if (was?.state === "running" && job?.state !== "running") {
      await loadMaps();                    // the rows as they are now, then the end is said
      return;
    }
    render();
    askLater();
  }

  function pressed(id: string): void {
    const row = answer?.maps.find((one) => one.id === id);
    if (!row) return;
    if (row.state === "installed") {
      confirming = { id, what: "remove" };
      render();
      rows.get(id)?.no.focus();
      return;
    }
    if (row.state !== "available" || row.blocked) return;
    busy.add(id);
    said.delete(id);
    render();
    api.startMap(id).then((answered) => {
      busy.delete(id);
      const started = cleanMapJobAnswer(answered);
      if (started) job = started;
      heard();
      void loadMaps();
    }, (error) => {
      busy.delete(id);
      say(id, refusalWords(error), true);
      void loadMaps();
    });
  }

  function confirmed(id: string): void {
    const what = confirming?.what;
    if (!what || busy.has(id)) return;
    busy.add(id);
    render();
    if (what === "cancel") {
      api.cancelMap().then((answered) => {
        busy.delete(id);
        confirming = null;
        const ended = cleanMapJobAnswer(answered);
        if (ended) job = ended;
        heard();
        void loadMaps();
      }, (error) => {
        busy.delete(id);
        confirming = null;
        say(id, refusalWords(error), true);
        void loadMaps();
      });
      return;
    }
    api.removeMap(id).then((answered) => {
      busy.delete(id);
      confirming = null;
      const body = answered as { later?: unknown; said?: unknown } | null;
      const words = typeof body?.said === "string" ? body.said.slice(0, 160) : "Removed.";
      say(id, body?.later === true ? LATER_REMOVE_WORDS : words);
      void loadMaps().then(() => rows.get(id)?.get.focus());
    }, (error) => {
      busy.delete(id);
      confirming = null;
      say(id, refusalWords(error), true);
      void loadMaps();
    });
  }

  function openPublisher(id: string): void {
    api.openLink(`map:${id}`).then(
      () => { say(id, "Opened in your browser.", false, SAID_FOR_MS * 2); render(); },
      (error) => { say(id, refusalWords(error), true); render(); },
    );
  }

  return {
    shown(): void {
      void loadMaps();
    },
    left(): void {
      stopAsking();
      confirming = null;
    },
    stateChanged(): void {
      const key = packsKey(bus.latest("state")?.packs);
      if (key === packsSeen) return;
      packsSeen = key;
      if (isFront()) void loadMaps();
    },
  };
}
