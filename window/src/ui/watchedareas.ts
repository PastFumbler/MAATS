// Watched areas (docs/ARCHITECTURE.md, "Watched areas (part 1)" and "(part 2)"): ONE block, #newspanel-watch, in the News tab above
// the list, built here whole so that it can move as one piece (the panel only says when it is on show).
//
// "Draw an area" offers a box or a freehand shape; the map side (watchedmap.ts) draws it and says how it ended; a name
// is asked inside the block, and the engine keeps the area on this PC. Each area's row says how many items are new
// since it was last looked at, and has Show on map, Rename, Redraw and Remove (which asks once, inside the row). Opened,
// a row lists the items held now: those new since the area was last looked at ("While you were away"), with "Mark as
// seen", and the earlier ones. An item opens in the News tab's own item view. "Show my areas on the map" (a setting)
// draws their outlines and names.
//
// It asks the engine once when the News layer comes on (so that the map can draw the areas even before the tab is in
// front), when the block comes on show, and while it is on show when the news changes (at most every few seconds), or
// a moment after an answer that says the engine is still looking (then "Mark as seen" waits). A late answer is dropped. Everything the engine sends is checked in watchedareaslogic.ts and put on the page as plain
// text (textContent) only; the window never receives an article's address: an item opens by its id.
//
// Part 2: an open row also has "Write a summary" (ui/areasummary.ts draws it): the local AI on this PC writes a short
// summary of what is new in the area from official notices, the app's own counts and where the user's favourites in it
// are (never a headline); the engine does the work, this block follows its job each second while on show (one started
// elsewhere, or when the app opened, is found as the row opens and at each refresh of the news), announces its step in
// the block's own line as it changes, and reads the summary when it ends.
//
// Busy places on the map: a busiest place's Watch button offers its name and box ("areas:offer"), and the block goes
// straight to its naming step; Save and Cancel are the drawing's own.

import { api, EngineSaid } from "../api";
import { factShowOf, POLL_FOR_MS, POLL_MS, STOP_GUARD_MS } from "../briefinglogic";
import { bus } from "../bus";
import { engineNow } from "../clock";
import { isNewsId, newsAge } from "../newslogic";
import type { NewsRow } from "../protocol";
import {
  AWAY_HEAD, awayWords, BOX_WORDS, CANCEL_WORDS, CHOOSE_REDRAW_WORDS, CHOOSE_WORDS, cleanAreaItems, cleanAreaName,
  cleanWatched, CONFIRM_WORDS, DRAW_TIP, DRAW_WORDS, drawnWords, EARLIER_HEAD, FREE_WORDS, HEAD_WORDS,
  HINT_BOX_WORDS, HINT_FREE_WORDS, KEPT_WORDS, LIMIT_WORDS, LOOKING_MS, LOOKING_TRIES, LOOKING_WORDS, madeOf,
  mapAreaOf, moreWords, NAME_LABEL,
  NAME_MISSING_WORDS, NAME_MOST, newWords, NO_WORDS, NONE_HELD_WORDS, NONE_NEW_WORDS, NOTE_WORDS, ON_MAP_WORDS,
  REDRAW_WORDS, REDRAWN_WORDS, REFRESH_MS, refusedWords, REMOVE_WORDS, removedWords, RENAME_LABEL, RENAME_WORDS,
  RENAMED_WORDS, SAVE_WORDS, savedWords, SEEN_DONE_WORDS, SEEN_WORDS, SHOW_WORDS, WAITING_WORDS, YES_WORDS, yesLabel,
} from "../watchedareaslogic";
import {
  cleanAreaJob, cleanAreaSummary, NOTICE_GONE, SUMMARY_TOO_LONG, summaryEndWords, summaryStepSaid, summaryTimeWords,
} from "../watchedareaslogic";
import type {
  AreaFact, AreaItems, AreaJob, AreaSummary, DrawKind, DrawResult, WatchedArea, WatchedList, WireShape,
} from "../watchedareaslogic";
import { OFFER_BUSY_WORDS } from "../busymaplogic";
import { summaryPart } from "./areasummary";
import { byId, el, watch } from "./kit";
import { onDock } from "./newstabs";
import { setTip } from "./tooltip";

export interface WatchedAreasView {
  /** Is the block on show now (the panel says so whenever that may have changed). */
  setShown(shown: boolean): void;
}

type Mode = "list" | "choose" | "drawing" | "naming" | "saving";

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** A line of words, hidden while it has none. */
function setLine(node: HTMLElement, text: string): void {
  setText(node, text);
  node.hidden = text === "";
}

function made<K extends keyof HTMLElementTagNameMap>(tag: K, id: string, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = el(tag, className, text);
  node.id = id;
  return node;
}

function button(className: string, text: string, act?: string): HTMLButtonElement {
  const node = el("button", className, text);
  node.type = "button";
  if (act) node.dataset.act = act;
  return node;
}

function sourceWords(row: Pick<NewsRow, "source" | "also">): string {
  return row.also.length ? `${row.source}, also in ${row.also.join(", ")}` : row.source;
}

/** An item's row, as the News list has it (the panel's 20-second rewrite keeps its age fresh). */
export function itemRow(row: NewsRow): HTMLLIElement {
  const line = el("li", "news-line");
  const choose = button("news-row", "");
  choose.dataset.news = row.id;
  choose.dataset.kind = row.kind;
  choose.dataset.severity = String(row.severity);
  choose.dataset.read = String(row.read);
  const facts = el("span", "news-facts");
  const age = el("span", "news-age", newsAge(engineNow() - row.published));
  age.dataset.published = String(row.published);
  facts.append(el("span", "news-source", sourceWords(row)), age);
  choose.append(el("span", "news-title", row.title), facts);
  line.append(choose);
  return line;
}

export function initWatchedAreas(): WatchedAreasView {
  const root = byId("newspanel-watch");
  const itemView = byId("newspanel-item");
  const head = made("h3", "newspanel-watch-head", "", HEAD_WORDS);
  root.setAttribute("aria-labelledby", head.id);
  const note = made("p", "newspanel-watch-note", "news-watch-note", NOTE_WORDS);
  // "While you were away: ...": always in the page (emptied, never hidden), so that a change of the counts, and the
  // first count after the app opens, is announced.
  const away = made("p", "newspanel-watch-away", "news-watch-away");
  away.setAttribute("role", "status");
  const wait = made("p", "newspanel-watch-wait", "news-watch-small");
  // Always in the page (never hidden), so what it says is announced.
  const said = made("p", "newspanel-watch-said", "news-watch-said");
  said.setAttribute("role", "status");
  const tools = made("div", "newspanel-watch-tools", "news-watch-tools");
  const draw = made("button", "newspanel-watch-draw", "news-watch-button", DRAW_WORDS);
  draw.type = "button";
  draw.setAttribute("aria-disabled", "false");
  setTip(draw, DRAW_TIP);
  // The heading and "Draw an area" share one line, so the block stays small above the list.
  const top = el("div", "news-watch-top");
  top.append(head, draw);
  const onMap = made("button", "newspanel-watch-onmap", "news-watch-switch", ON_MAP_WORDS);
  onMap.type = "button";
  tools.append(onMap);
  const choose = made("div", "newspanel-watch-choose", "news-watch-choose");
  choose.setAttribute("role", "group");
  choose.setAttribute("aria-label", CHOOSE_WORDS);
  const chooseWords = made("p", "newspanel-watch-choose-words", "news-watch-small", CHOOSE_WORDS);
  const boxButton = made("button", "newspanel-watch-box", "news-watch-button", BOX_WORDS);
  boxButton.type = "button";
  const freeButton = made("button", "newspanel-watch-free", "news-watch-button", FREE_WORDS);
  freeButton.type = "button";
  const chooseCancel = made("button", "newspanel-watch-choose-cancel", "news-watch-button", CANCEL_WORDS);
  chooseCancel.type = "button";
  choose.append(chooseWords, boxButton, freeButton, chooseCancel);
  const drawing = made("div", "newspanel-watch-drawing", "news-watch-drawing");
  const hint = made("p", "newspanel-watch-hint", "news-watch-hint");
  hint.setAttribute("role", "status");
  const stop = made("button", "newspanel-watch-stop", "news-watch-button", CANCEL_WORDS);
  stop.type = "button";
  // The keyboard is on Cancel while drawing: what to do is said with it.
  stop.setAttribute("aria-describedby", hint.id);
  drawing.append(hint, stop);
  const nameForm = made("form", "newspanel-watch-name-form", "news-watch-name-form");
  const nameLabel = made("label", "newspanel-watch-name-label", "news-watch-small", NAME_LABEL);
  nameLabel.htmlFor = "newspanel-watch-name";
  const nameBox = made("input", "newspanel-watch-name", "news-watch-input");
  nameBox.type = "text";
  nameBox.maxLength = NAME_MOST;
  nameBox.autocomplete = "off";
  nameBox.spellcheck = false;
  const save = made("button", "newspanel-watch-save", "news-watch-button", SAVE_WORDS);
  save.type = "submit";
  save.setAttribute("aria-disabled", "false");
  const nameCancel = made("button", "newspanel-watch-name-cancel", "news-watch-button", CANCEL_WORDS);
  nameCancel.type = "button";
  nameForm.append(nameLabel, nameBox, save, nameCancel);
  const listEl = made("ul", "newspanel-watch-list", "news-watch-list");
  listEl.setAttribute("aria-labelledby", head.id);
  root.replaceChildren(top, note, away, wait, said, tools, choose, drawing, nameForm, listEl);
  root.dataset.state = "list";
  root.hidden = true;

  let layerOn = false;
  let shown = false;
  /** Goes up when the layer goes off: answers still on their way are dropped. */
  let turn = 0;
  /** Only the newest request of the list (or of an area's items) is taken. */
  let listAsked = 0, itemsAsked = 0;
  let list: WatchedList | null = null;
  let openId: string | null = null;
  let items: AreaItems | null = null;
  let mode: Mode = "list";
  /** What a drawing is for: a new area, or the new shape of one. */
  let redrawing: string | null = null;
  let pending: WireShape | null = null;
  let confirming: string | null = null;
  let renaming: string | null = null;
  let heldRev = -1;
  let refreshTimer = 0;
  /** Asks again while the engine says it is still looking; at most LOOKING_TRIES times in a row. */
  let lookTimer = 0, lookTries = 0;
  let askedAt = -Infinity;
  let rowsKey = "", mapKey = "";
  /** The item opened from the block, and the list it was in: back from its view, the keyboard comes back to it. */
  let openedFrom: string | null = null;
  let openedList: string | null = null;
  /** The open row's summary (part 2): what was read, and the job being followed. */
  let sum: {
    area: string; summary: AreaSummary | null; job: AreaJob | null; factsOpen: boolean; storiesOpen: string | null;
  } | null = null;
  /** Goes up when the summary on show changes hands (another row, a Stop): a late answer is dropped. */
  let sumTurn = 0, sumAsked = 0;
  let pollTimer = 0, tickTimer = 0, pollSince = 0, jobAt = 0, stopFrom = 0;
  let starting = false, stopping = false;
  /** A favourite's fact moves the map only once the summary was read after the favourites last changed. */
  let favouritesNow = 0, favouritesRead = 0;

  const say = (text: string): void => setText(said, text);
  const areaNamed = (id: string | null): WatchedArea | undefined => list?.areas.find((one) => one.id === id);
  const onMapNow = (): boolean => bus.latest("state")?.settings.areas_on_map !== false;
  const refused = (error: unknown): string => {
    console.warn("a watched area request failed", error);
    return error instanceof EngineSaid ? refusedWords(error.sentence, error.status) : refusedWords(null, null);
  };

  function emitMap(): void {
    const areas = layerOn && list && onMapNow() ? list.areas.map(mapAreaOf) : null;
    const key = JSON.stringify(areas);
    if (key === mapKey) return;
    mapKey = key;
    bus.emit("areas:map", areas ? { areas } : null);
  }

  function showMode(): void {
    root.dataset.state = mode;
    draw.hidden = mode !== "list";
    choose.hidden = mode !== "choose";
    drawing.hidden = mode !== "drawing";
    nameForm.hidden = mode !== "naming" && mode !== "saving";
    save.setAttribute("aria-disabled", String(mode === "saving"));
    setText(chooseWords, redrawing ? CHOOSE_REDRAW_WORDS : CHOOSE_WORDS);
  }

  function showTop(): void {
    const areas = list?.areas ?? [];
    const fresh = areas.reduce((sum, area) => sum + area.newCount, 0);
    setText(away, fresh > 0 ? awayWords(fresh, areas.filter((area) => area.newCount > 0).length) : "");
    setLine(wait, list?.waiting && areas.length > 0 ? WAITING_WORDS : "");
    // With no area there is nothing to show on the map: the switch waits for the first one.
    tools.hidden = areas.length === 0 || mode !== "list";
    draw.setAttribute("aria-disabled", String(areas.length >= (list?.most ?? Infinity)));
    onMap.setAttribute("aria-pressed", String(onMapNow()));
    showMode();
  }

  function itemsPart(area: WatchedArea): HTMLElement {
    const box = el("div", "news-watch-items");
    const shownItems = items && items.area.id === area.id ? items : null;
    if (!shownItems) return box;
    box.append(el("h4", "news-watch-items-head", AWAY_HEAD));
    // While the engine is still looking, what it found may not all be here yet: "Mark as seen" waits for it.
    if (shownItems.looking) box.append(el("p", "news-watch-looking", LOOKING_WORDS));
    if (shownItems.fresh.length) {
      const fresh = el("ul", "news-watch-new");
      fresh.dataset.list = "new";
      fresh.append(...shownItems.fresh.map(itemRow));
      box.append(fresh);
      if (!shownItems.looking) box.append(button("news-watch-button news-watch-seen", SEEN_WORDS, "seen"));
    } else if (!shownItems.looking) box.append(el("p", "news-watch-none-new", NONE_NEW_WORDS));
    if (shownItems.earlier.length) {
      box.append(el("h4", "news-watch-items-head", EARLIER_HEAD));
      const earlier = el("ul", "news-watch-earlier");
      earlier.dataset.list = "earlier";
      earlier.append(...shownItems.earlier.map(itemRow));
      box.append(earlier);
    }
    const more = [
      shownItems.freshTotal > shownItems.fresh.length ? moreWords(shownItems.fresh.length, shownItems.freshTotal) : "",
      shownItems.earlierTotal > shownItems.earlier.length
        ? moreWords(shownItems.earlier.length, shownItems.earlierTotal) : "",
    ].filter(Boolean);
    if (more.length) box.append(el("p", "news-watch-more", more.join(" ")));
    if (!shownItems.fresh.length && !shownItems.earlier.length && !shownItems.looking) {
      box.append(el("p", "news-watch-small", NONE_HELD_WORDS));
    }
    box.append(el("p", "news-watch-kept", KEPT_WORDS));
    return box;
  }

  function rowOf(area: WatchedArea): HTMLLIElement {
    const line = el("li", "news-watch-area");
    line.dataset.area = area.id;
    const open = button("news-watch-open", "", "open");
    open.setAttribute("aria-expanded", String(openId === area.id));
    const counted = el("span", "news-watch-count", newWords(area.newCount));
    counted.dataset.new = String(area.newCount > 0);
    open.append(el("span", "news-watch-name", area.name), counted);
    const acts = el("div", "news-watch-acts");
    acts.append(button("news-watch-act news-watch-show", SHOW_WORDS, "show"),
      button("news-watch-act news-watch-rename", RENAME_WORDS, "rename"),
      button("news-watch-act news-watch-redraw", REDRAW_WORDS, "redraw"),
      button("news-watch-act news-watch-remove", REMOVE_WORDS, "remove"));
    for (const act of acts.querySelectorAll<HTMLElement>("button")) act.setAttribute("aria-label", `${act.textContent}: ${area.name}`);
    line.append(open, acts);
    if (confirming === area.id) {
      // The question is the group's name and the buttons' description: said when the keyboard lands on "Keep it".
      const ask = el("div", "news-watch-confirm-box");
      const question = made("p", `newspanel-watch-confirm-${area.id.slice(2)}`, "news-watch-confirm", CONFIRM_WORDS);
      ask.setAttribute("role", "group");
      ask.setAttribute("aria-labelledby", question.id);
      const yes = button("news-watch-button news-watch-yes", YES_WORDS, "yes");
      yes.setAttribute("aria-label", yesLabel(area.name));
      const no = button("news-watch-button news-watch-no", NO_WORDS, "no");
      for (const one of [yes, no]) one.setAttribute("aria-describedby", question.id);
      ask.append(question, yes, no);
      line.append(ask);
    }
    if (renaming === area.id) {
      const form = el("form", "news-watch-rename-form");
      form.dataset.act = "rename-form";
      const box = el("input", "news-watch-input news-watch-rename-box");
      box.type = "text";
      box.maxLength = NAME_MOST;
      box.autocomplete = "off";
      box.spellcheck = false;
      box.value = area.name;
      box.setAttribute("aria-label", RENAME_LABEL);
      const ok = el("button", "news-watch-button news-watch-rename-save", SAVE_WORDS);
      ok.type = "submit";
      form.append(box, ok, button("news-watch-button news-watch-rename-cancel", CANCEL_WORDS, "rename-cancel"));
      line.append(form);
    }
    if (openId === area.id) {
      if (sum && sum.area === area.id) {
        const working = sum.job?.state === "running" ? { step: sum.job.step, seconds: jobSecondsNow() } : null;
        line.append(summaryPart({ name: area.name, summary: sum.summary, working, factsOpen: sum.factsOpen,
          storiesOpen: sum.storiesOpen, now: engineNow() }, itemRow));
      }
      line.append(itemsPart(area));
    }
    return line;
  }

  /** The rows: rebuilt only when what they say has changed (the keyboard's place and a name being typed survive). */
  function showRows(): void {
    const areas = list?.areas ?? [];
    const rowKey = (row: NewsRow): unknown[] => [row.id, row.title, row.source, row.also, row.published, row.read];
    const key = JSON.stringify([areas.map((area) => [area.id, area.name, area.newCount]), openId, confirming, renaming,
      items && openId === items.area.id ? [items.fresh.map(rowKey), items.earlier.map(rowKey), items.freshTotal,
        items.earlierTotal, items.looking] : null,
      sum && sum.area === openId ? [sum.summary, sum.job?.state === "running" ? sum.job.step : null, sum.factsOpen,
        sum.storiesOpen] : null]);
    if (key === rowsKey) return;
    rowsKey = key;
    const active = document.activeElement instanceof HTMLElement && listEl.contains(document.activeElement)
      ? document.activeElement : null;
    const where = active?.closest<HTMLElement>("[data-area]")?.dataset.area;
    const act = active?.dataset.act, news = active?.dataset.news, fact = active?.dataset.fact;
    const inList = active?.closest<HTMLElement>("[data-list]")?.dataset.list;
    const typing = active instanceof HTMLInputElement ? { value: active.value, from: active.selectionStart, to: active.selectionEnd } : null;
    const oldBox = listEl.querySelector<HTMLInputElement>(".news-watch-rename-box");
    const draft = oldBox ? { area: oldBox.closest<HTMLElement>("[data-area]")?.dataset.area, value: oldBox.value } : null;
    listEl.replaceChildren(...areas.map(rowOf));
    const newBox = listEl.querySelector<HTMLInputElement>(".news-watch-rename-box");
    if (newBox && draft && draft.area === renaming) newBox.value = draft.value;
    if (!where) return;
    const row = listEl.querySelector<HTMLElement>(`[data-area="${where}"]`);
    if (!row) return;
    if (typing && newBox) {
      newBox.focus({ preventScroll: true });
      newBox.setSelectionRange(typing.from, typing.to);
    } else if (news && isNewsId(news)) newsIn(row, news, inList ?? null)?.focus({ preventScroll: true });
    else if (act && fact && /^F\d{2}$/.test(fact)) {
      (row.querySelector<HTMLElement>(`[data-act="${act}"][data-fact="${fact}"]`)
        ?? row.querySelector<HTMLElement>(`[data-act="${act === "summary-cite" ? "summary-cite" : "summary-facts"}"]`)
        ?? row.querySelector<HTMLElement>(`[data-act="open"]`))?.focus({ preventScroll: true });
    } else if (act) {
      // "Write a summary" turns into Stop and back: the keyboard stays on that button.
      const same = act === "summary" || act === "summary-stop" ? ".news-watch-write" : `[data-act="${act}"]`;
      row.querySelector<HTMLElement>(same)?.focus({ preventScroll: true });
    }
  }

  /** An item's row in the block: in the list it was in (the summary's press, a count's stories, the area's items). */
  function newsIn(scope: ParentNode, id: string, list: string | null): HTMLElement | null {
    const inside = list && /^[a-z0-9-]{1,40}$/i.test(list) ? scope.querySelector<HTMLElement>(`[data-list="${list}"]`) : null;
    return (inside ?? scope).querySelector<HTMLElement>(`[data-news="${id}"]`)
      ?? scope.querySelector<HTMLElement>(`[data-news="${id}"]`);
  }

  function show(): void {
    showTop();
    showRows();
    emitMap();
  }

  function focusArea(id: string | null, act = "open"): void {
    const row = id ? listEl.querySelector<HTMLElement>(`[data-area="${id}"]`) : null;
    (row?.querySelector<HTMLElement>(`[data-act="${act}"]`) ?? (draw.hidden ? null : draw))?.focus({ preventScroll: true });
  }

  /** Takes a list the engine answered (to any request). */
  function take(answer: unknown): boolean {
    const next = cleanWatched(answer);
    if (!next) return false;
    list = next;
    if (openId && !next.areas.some((area) => area.id === openId)) {
      openId = null;
      items = null;
    }
    if (sum && sum.area !== openId) dropSummary();
    if (confirming && !areaNamed(confirming)) confirming = null;
    if (renaming && !areaNamed(renaming)) renaming = null;
    show();
    lookAgain(next.looking);
    return true;
  }

  /**
   * The engine answered before its look at the news was done (a new or redrawn shape on the full place lists may
   * take a few seconds): asked again a moment later, as no news message may come to say it is done.
   */
  function lookAgain(still: boolean): void {
    if (!still) {
      if (!list?.looking && !items?.looking) lookTries = 0;
      return;
    }
    if (lookTimer || !shown || !layerOn || lookTries >= LOOKING_TRIES) return;
    lookTries++;
    lookTimer = window.setTimeout(() => {
      lookTimer = 0;
      if (shown && layerOn) void load();
    }, LOOKING_MS);
  }

  function stopLooking(): void {
    clearTimeout(lookTimer);
    lookTimer = 0;
    lookTries = 0;
  }

  async function load(): Promise<void> {
    if (!layerOn) return;
    const mine = turn, asked = ++listAsked;
    askedAt = performance.now();
    heldRev = bus.latest("news")?.rev ?? heldRev;
    let answer: unknown;
    try {
      answer = await api.getAreas();
    } catch (error) {
      if (mine === turn && asked === listAsked && shown) say(refused(error));
      return;
    }
    if (mine !== turn || asked !== listAsked) return;
    take(answer);
    if (openId && shown) void loadItems(openId);
  }

  async function loadItems(id: string): Promise<void> {
    const mine = turn, asked = ++itemsAsked;
    let answer: unknown;
    try {
      answer = await api.getAreaItems(id);
    } catch (error) {
      if (mine === turn && asked === itemsAsked) say(refused(error));
      return;
    }
    if (mine !== turn || asked !== itemsAsked || openId !== id) return;
    const next = cleanAreaItems(answer);
    if (!next) return;
    items = next;
    // The summary's press stories are those held now: read again with the items (not while one is being written), and
    // a summary being written for the area meanwhile (when the app opened, or in another window) is found and followed.
    if (sum?.area === id && sum.job?.state !== "running" && !starting) void lookSummary(id);
    // The row's count follows the items' own answer.
    if (list) list = { ...list, areas: list.areas.map((area) => (area.id === id ? next.area : area)) };
    show();
    lookAgain(next.looking);
  }

  function refreshSoon(): void {
    if (refreshTimer) return;
    const wait = Math.max(0, REFRESH_MS - (performance.now() - askedAt));
    refreshTimer = window.setTimeout(() => {
      refreshTimer = 0;
      if (shown && layerOn) void load();
    }, wait);
  }

  // ------------------------------------------------------------ an area's summary (part 2)

  function jobSecondsNow(): number {
    return (sum?.job?.seconds ?? 0) + (performance.now() - jobAt) / 1000;
  }

  function stopTimers(): void {
    clearTimeout(pollTimer);
    clearInterval(tickTimer);
    pollTimer = tickTimer = 0;
  }

  function dropSummary(): void {
    sumTurn++;
    stopTimers();
    sum = null;
  }

  /** The wait line's time, kept fresh in place (the rows are not rebuilt each second). */
  function tick(): void {
    const time = listEl.querySelector<HTMLElement>(".news-watch-summary-time");
    if (time) setText(time, summaryTimeWords(jobSecondsNow()));
  }

  /** The open row's summary: its job (followed while it runs) and the summary itself. */
  function openSummary(id: string): void {
    dropSummary();
    sum = { area: id, summary: null, job: null, factsOpen: false, storiesOpen: null };
    void lookSummary(id);
  }

  async function loadSummary(id: string): Promise<AreaSummary | null | false> {
    const mine = sumTurn, asked = ++sumAsked, favourites = favouritesNow;
    let answer: unknown;
    try {
      answer = await api.getAreaSummary(id);
    } catch (error) {
      if (mine === sumTurn && asked === sumAsked && sum?.area === id) say(refused(error));
      return false;
    }
    if (mine !== sumTurn || asked !== sumAsked || sum?.area !== id) return false;
    const raw = typeof answer === "object" && answer !== null ? (answer as { summary?: unknown }).summary : null;
    const next = raw === null || raw === undefined ? null : cleanAreaSummary(raw, id);
    sum.summary = next;
    favouritesRead = favourites;
    if (sum.storiesOpen && !next?.facts.some((fact) => fact.id === sum?.storiesOpen)) sum.storiesOpen = null;
    show();
    return next;
  }

  async function askJob(id: string): Promise<AreaJob | null | false> {
    const mine = sumTurn;
    try {
      const answer = await api.getAreaSummaryJob(id);
      if (mine !== sumTurn || sum?.area !== id) return false;
      return cleanAreaJob(typeof answer === "object" && answer !== null ? (answer as { job?: unknown }).job : null, id);
    } catch (error) {
      if (mine === sumTurn) console.warn("could not ask how the area summary stands", error);
      return false;
    }
  }

  /** Where the area's summary being written stands (a job started elsewhere, or when the app opened), and the
   * summary. */
  async function lookSummary(id: string): Promise<void> {
    const job = await askJob(id);
    if (job === false && sum?.area !== id) return;
    // Not while this page's own press of Write is under way or followed already (that one is followed as it is).
    if (job && job.state === "running" && !starting && sum?.job?.state !== "running") {
      pollSince = performance.now();
      follow(job);
    }
    await loadSummary(id);
  }

  /** Follows a running job. Its step is announced in the block's line when it changes (`announce` false: the line
   * says something else first, a refusal). */
  function follow(job: AreaJob, announce = true): void {
    if (!sum || sum.area !== job.area) return;
    const was = sum.job?.state === "running" ? sum.job.step : undefined;
    sum.job = job;
    jobAt = performance.now();
    if (was !== job.step) {
      show();
      if (announce) say(summaryStepSaid(job.step));
    } else tick();
    if (!tickTimer) tickTimer = window.setInterval(tick, 1000);
    clearTimeout(pollTimer);
    const mine = sumTurn;
    pollTimer = window.setTimeout(() => void poll(job.area, mine), POLL_MS);
  }

  async function poll(id: string, mine: number): Promise<void> {
    if (mine !== sumTurn || !shown || sum?.area !== id) return;
    if (performance.now() - pollSince > POLL_FOR_MS) {
      stopTimers();
      if (sum.job) sum.job = { ...sum.job, state: "failed" };
      show();
      say(SUMMARY_TOO_LONG);
      return;
    }
    const job = await askJob(id);
    if (mine !== sumTurn || sum?.area !== id) return;
    if (job === false) {
      pollTimer = window.setTimeout(() => void poll(id, mine), POLL_MS * 2);
      return;
    }
    if (job?.state === "running") {
      follow(job);
      return;
    }
    await ended(id, job);
  }

  /** A job that is over: the summary read again, and the block's line says how it ended (announced). */
  async function ended(id: string, job: AreaJob | null): Promise<void> {
    stopTimers();
    if (!sum || sum.area !== id) return;
    sum.job = job;
    show();
    const s = await loadSummary(id);
    if (s !== false) say(summaryEndWords(job, s));
  }

  async function writeSummary(area: WatchedArea): Promise<void> {
    if (!sum || sum.area !== area.id || sum.job?.state === "running" || starting) return;
    const mine = sumTurn;
    say(summaryStepSaid("gathering"));
    starting = true;
    pollSince = performance.now();
    sum.job = { state: "running", step: "gathering", seconds: 0, model: null, by: "button", area: area.id, note: null };
    jobAt = performance.now();
    stopFrom = performance.now() + STOP_GUARD_MS;
    show();
    try {
      const answer = await api.makeAreaSummary(area.id);
      if (mine !== sumTurn || !sum) return;
      const job = cleanAreaJob(typeof answer === "object" && answer !== null ? (answer as { job?: unknown }).job : null,
        area.id);
      if (!job) {
        sum.job = null;
        show();
        say(summaryEndWords({ state: "failed", note: null }, null));
        return;
      }
      if (job.state === "running") follow(job);
      else await ended(area.id, job);
    } catch (error) {
      if (mine !== sumTurn || !sum) return;
      sum.job = null;
      show();
      say(refused(error));
      // Busy with this area already (started when the app opened, or in another window): follow that one.
      if (error instanceof EngineSaid && error.status === 409) {
        const job = await askJob(area.id);
        if (mine === sumTurn && job && job.state === "running") {
          pollSince = performance.now();
          follow(job, false);
        }
      }
    } finally {
      starting = false;
    }
  }

  async function stopSummary(area: WatchedArea): Promise<void> {
    if (!sum || sum.area !== area.id || sum.job?.state !== "running" || stopping || starting) return;
    if (performance.now() < stopFrom) return;     // the second click of a double-click
    stopping = true;
    const mine = sumTurn;
    try {
      await api.stopAreaSummary(area.id);
      if (mine !== sumTurn || !sum) return;
      await ended(area.id, { ...sum.job, state: "stopped" });
    } catch (error) {
      if (mine !== sumTurn || !sum) return;
      say(refused(error));
      // Too late (being saved, or it ended): follow it to its end, which says how it went.
      const job = await askJob(area.id);
      if (mine !== sumTurn) return;
      if (job && job.state === "running") follow(job);
      else await ended(area.id, job === false ? null : job);
    } finally {
      stopping = false;
    }
  }

  function factOf(id: string | undefined): AreaFact | undefined {
    return id ? sum?.summary?.facts.find((fact) => fact.id === id) : undefined;
  }

  function fly(fact: AreaFact): void {
    if (!fact.place || (fact.kind === "favourite" && favouritesNow !== favouritesRead)) return;
    bus.emit("place:show", factShowOf(fact.place));
  }

  /** "Open the notice": a news item in the News tab's own item view; a hazard's or a government's page by the
   * engine, which is sent only the notice's id. */
  function openNotice(fact: AreaFact): void {
    const open = fact.open;
    if (!open) return;
    if ("news" in open) {
      if (isNewsId(open.news)) openItem(open.news, `notice-${fact.id}`);
      return;
    }
    const opened = "hazard" in open ? api.openHazard(open.hazard)
      : api.openAdvisory(open.advisory.slice(0, open.advisory.indexOf(":")),
        open.advisory.slice(open.advisory.indexOf(":") + 1));
    opened.catch((error) => {
      console.warn("could not open the notice", error);
      say(NOTICE_GONE);
    });
  }

  function toggleStories(fact: AreaFact): void {
    if (!sum || fact.stories.length === 0) return;
    sum.storiesOpen = sum.storiesOpen === fact.id ? null : fact.id;
    show();
  }

  // ------------------------------------------------------------ drawing

  function startChoosing(id: string | null): void {
    if (!id && list && list.areas.length >= list.most) {
      say(LIMIT_WORDS);
      return;
    }
    redrawing = id;
    mode = "choose";
    confirming = renaming = null;
    say("");
    show();
    boxButton.focus({ preventScroll: true });
  }

  function startDrawing(kind: DrawKind): void {
    mode = "drawing";
    setText(hint, kind === "box" ? HINT_BOX_WORDS : HINT_FREE_WORDS);
    show();
    stop.focus({ preventScroll: true });
    bus.emit("areas:draw", { kind });
  }

  function backToList(focus: string | null = null, act = "open"): void {
    const inBlock = root.contains(document.activeElement) || document.activeElement === document.body;
    const from = redrawing;
    mode = "list";
    redrawing = null;
    pending = null;
    show();
    if (inBlock) focusArea(focus ?? from, focus || !from ? act : "redraw");
  }

  async function drawn(result: DrawResult): Promise<void> {
    if (mode !== "drawing") return;
    if (!result.ok) {
      say(drawnWords(result.why));
      backToList();
      return;
    }
    if (!redrawing) {
      pending = result.shape;
      mode = "naming";
      nameBox.value = "";
      say("");
      show();
      nameBox.focus({ preventScroll: true });
      return;
    }
    const id = redrawing;
    const mine = turn;
    mode = "saving";
    show();
    try {
      const answer = await api.reshapeArea(id, result.shape);
      if (mine !== turn) return;
      take(answer);
      say(REDRAWN_WORDS);
      if (openId === id) {
        items = null;
        // A new shape: its summary went with what was found in the old one.
        openSummary(id);
        void loadItems(id);
      }
    } catch (error) {
      if (mine !== turn) return;
      say(refused(error));
    }
    backToList(id, "redraw");
  }

  /**
   * A busiest place's Watch button ("Busy places on the map"): straight to the naming step with its name and box, as
   * after a drawing. Not while an area is being drawn, named or saved, nor past the most areas the app keeps.
   */
  async function offered(offer: { name: string; shape: WireShape; hint: string }): Promise<void> {
    if (!layerOn || !shown) return;
    const busy = (): boolean => mode === "drawing" || mode === "naming" || mode === "saving";
    if (!busy() && !list) {
      const mine = turn;
      await load();
      if (mine !== turn || !layerOn || !shown || !list) return;
    }
    root.scrollIntoView({ block: "nearest" });
    if (busy()) {
      say(OFFER_BUSY_WORDS);
      return;
    }
    if (list && list.areas.length >= list.most) {
      say(LIMIT_WORDS);
      return;
    }
    pending = offer.shape;
    mode = "naming";
    redrawing = null;
    confirming = renaming = null;
    nameBox.value = offer.name.slice(0, NAME_MOST);
    say(offer.hint);
    show();
    nameBox.focus({ preventScroll: true });
    nameBox.select();
  }

  async function saveName(): Promise<void> {
    if (mode !== "naming" || !pending) return;
    const name = cleanAreaName(nameBox.value);
    if (!name) {
      say(NAME_MISSING_WORDS);
      nameBox.focus({ preventScroll: true });
      return;
    }
    const mine = turn;
    mode = "saving";
    show();
    let answer: unknown;
    try {
      answer = await api.addArea(name, pending);
    } catch (error) {
      if (mine !== turn) return;
      mode = "naming";
      show();
      say(refused(error));
      nameBox.focus({ preventScroll: true });
      return;
    }
    if (mine !== turn) return;
    take(answer);
    say(savedWords(name));
    backToList(madeOf(answer));
  }

  // ------------------------------------------------------------ a row's buttons

  async function change(work: () => Promise<unknown>, done: string, focus: { id: string | null; act: string }): Promise<void> {
    const mine = turn;
    try {
      const answer = await work();
      if (mine !== turn) return;
      take(answer);
      say(done);
    } catch (error) {
      if (mine !== turn) return;
      say(refused(error));
    }
    focusArea(focus.id, focus.act);
  }

  function openItem(id: string, list: string | null): void {
    openedFrom = id;
    openedList = list;
    bus.emit("news:select", { id, from: "list" });
    document.getElementById("newsitem-back")?.focus({ preventScroll: true });
  }

  listEl.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLElement>("[data-news]");
    if (item?.dataset.news && isNewsId(item.dataset.news)) {
      openItem(item.dataset.news, item.closest<HTMLElement>("[data-list]")?.dataset.list ?? null);
      return;
    }
    const act = target?.closest<HTMLElement>("button[data-act]")?.dataset.act;
    const id = target?.closest<HTMLElement>("[data-area]")?.dataset.area ?? null;
    const area = areaNamed(id);
    if (!act || !area || mode === "saving" || (act === "redraw" && mode !== "list")) return;
    switch (act) {
      case "open":
        openId = openId === area.id ? null : area.id;
        if (items?.area.id !== openId) items = null;
        if (openId) openSummary(openId);
        else dropSummary();
        show();
        if (openId) void loadItems(openId);
        break;
      case "summary":
        void writeSummary(area);
        break;
      case "summary-stop":
        void stopSummary(area);
        break;
      case "summary-facts":
        if (sum?.area === area.id) {
          sum.factsOpen = !sum.factsOpen;
          show();
        }
        break;
      case "summary-stories": {
        const fact = factOf(target?.closest<HTMLElement>("[data-fact]")?.dataset.fact);
        if (fact) toggleStories(fact);
        break;
      }
      case "summary-map": {
        const fact = factOf(target?.closest<HTMLElement>("[data-fact]")?.dataset.fact);
        if (fact) fly(fact);
        break;
      }
      case "summary-notice": {
        const fact = factOf(target?.closest<HTMLElement>("[data-fact]")?.dataset.fact);
        if (fact) openNotice(fact);
        break;
      }
      case "summary-cite": {
        // An official fact's number opens its notice; a count's lists the stories it counts; else its place.
        const fact = factOf(target?.closest<HTMLElement>("[data-fact]")?.dataset.fact);
        if (!fact) break;
        if (fact.open) openNotice(fact);
        else if (fact.stories.length) toggleStories(fact);
        else fly(fact);
        break;
      }
      case "show":
        bus.emit("areas:fit", { id: area.id, bbox: area.bbox });
        break;
      case "rename":
        renaming = area.id;
        confirming = null;
        show();
        listEl.querySelector<HTMLInputElement>(".news-watch-rename-box")?.select();
        listEl.querySelector<HTMLInputElement>(".news-watch-rename-box")?.focus({ preventScroll: true });
        break;
      case "rename-cancel":
        renaming = null;
        show();
        focusArea(area.id, "rename");
        break;
      case "redraw":
        startChoosing(area.id);
        break;
      case "remove":
        confirming = area.id;
        renaming = null;
        show();
        focusArea(area.id, "no");
        break;
      case "no":
        confirming = null;
        show();
        focusArea(area.id, "remove");
        break;
      case "yes":
        confirming = null;
        void change(() => api.removeArea(area.id), removedWords(area.name), { id: null, act: "open" });
        break;
      case "seen":
        if (items && items.area.id === area.id && !items.looking) {
          const at = items.now;
          void change(async () => {
            const answer = await api.areaSeen(area.id, at);
            void loadItems(area.id);
            return answer;
          }, SEEN_DONE_WORDS, { id: area.id, act: "open" });
        }
        break;
    }
  });
  listEl.addEventListener("submit", (event) => {
    event.preventDefault();
    const form = event.target instanceof HTMLFormElement ? event.target : null;
    const id = form?.closest<HTMLElement>("[data-area]")?.dataset.area ?? null;
    const box = form?.querySelector<HTMLInputElement>(".news-watch-rename-box");
    const area = areaNamed(id);
    if (!area || !box || renaming !== area.id) return;
    const name = cleanAreaName(box.value);
    if (!name) {
      say(NAME_MISSING_WORDS);
      box.focus({ preventScroll: true });
      return;
    }
    renaming = null;
    void change(() => api.renameArea(area.id, name), RENAMED_WORDS, { id: area.id, act: "rename" });
  });
  listEl.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !(event.target instanceof HTMLInputElement)) return;
    const id = event.target.closest<HTMLElement>("[data-area]")?.dataset.area ?? null;
    event.preventDefault();
    event.stopPropagation();
    renaming = null;
    show();
    focusArea(id, "rename");
  });

  draw.addEventListener("click", () => startChoosing(null));
  boxButton.addEventListener("click", () => startDrawing("box"));
  freeButton.addEventListener("click", () => startDrawing("freehand"));
  chooseCancel.addEventListener("click", () => backToList());
  stop.addEventListener("click", () => bus.emit("areas:draw", null));
  nameForm.addEventListener("submit", (event) => {
    event.preventDefault();
    void saveName();
  });
  nameCancel.addEventListener("click", () => {
    say("");
    backToList();
  });
  nameBox.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    say("");
    backToList();
  });
  onMap.addEventListener("click", () => bus.emit("settings:set", { areas_on_map: !onMapNow() }));
  bus.on("areas:drawn", (result) => void drawn(result));
  bus.on("areas:offer", (offer) => void offered(offer));

  watch("state", (state) => {
    const on = state.layers.news === true;
    if (on !== layerOn) {
      layerOn = on;
      if (on) void load();
      else {
        // The layer went off: nothing of the news is kept on the page, and a drawing stops.
        turn++;
        if (mode === "drawing") bus.emit("areas:draw", null);
        clearTimeout(refreshTimer);
        refreshTimer = 0;
        stopLooking();
        list = null;
        items = null;
        mode = "list";
        redrawing = null;
        pending = null;
        confirming = renaming = null;
        openedFrom = openedList = null;
        dropSummary();
        say("");
      }
    }
    show();
  });
  bus.on("news", (brief) => {
    if (!shown || !layerOn || brief.rev === heldRev) return;
    refreshSoon();
  });
  // The favourites changed (one starred or unstarred, or a plane hidden at its owner's request): the summary on show
  // is read again, and no favourite's fact moves the map until it is here.
  bus.on("favourites", () => {
    if (!sum?.summary?.facts.some((fact) => fact.kind === "favourite")) return;
    favouritesNow++;
    if (shown && sum.job?.state !== "running") void loadSummary(sum.area);
  });
  // Back from an item opened here: the keyboard comes back to its row in the block, after the panel has done its own
  // (it would put it on the same item in the list below, and scroll there).
  onDock((now, before) => {
    if (now.item === before.item) return;
    if (openedFrom !== null && before.item === openedFrom && now.item === null) {
      const id = openedFrom, list = openedList;
      openedFrom = openedList = null;
      const active = document.activeElement;
      if (active instanceof HTMLElement && itemView.contains(active)) active.blur();
      // Opened by "Open the notice": back on that button; else on the item's row in its own list.
      const notice = list?.match(/^notice-(F\d{2})$/)?.[1];
      queueMicrotask(() => (notice
        ? listEl.querySelector<HTMLElement>(`[data-act="summary-notice"][data-fact="${notice}"]`)
          ?? listEl.querySelector<HTMLElement>(`[data-act="summary-cite"][data-fact="${notice}"]`)
        : newsIn(listEl, id, list))?.focus({ preventScroll: true }));
    } else if (now.item !== openedFrom) openedFrom = openedList = null;
  });

  show();
  return {
    setShown(next: boolean): void {
      if (next === shown) return;
      shown = next;
      root.hidden = !shown;
      if (!shown) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
        stopLooking();
        // A summary being written goes on in the engine: followed again when the block is back.
        stopTimers();
        if (mode === "drawing") bus.emit("areas:draw", null);
        return;
      }
      void load();
      if (sum) {
        sumTurn++;
        void lookSummary(sum.area);
      }
    },
  };
}
