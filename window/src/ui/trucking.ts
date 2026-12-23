// US trucking (docs/ARCHITECTURE.md, "US trucking news"): ONE block, #newspanel-trucking, in the News tab at the top of
// the Newest view, built here whole so that it can move as one piece (the panel only says when it is on show).
//
// It gathers the US trucking sources' stories again (they stay in the list below, on the map, in Busiest and in Area
// as well) and shows the weekly US diesel price at the pump beside them, with its week, its change and its credit.
// Folded at first, so the list under it keeps its room. Each source has its own switch in Settings, News, US trucking;
// with every one of them off the block is not shown at all.
//
// It asks the engine only while it is on show, again when the news changes (at most every few seconds) and when a
// US trucking source is switched; a late answer is dropped. Everything the engine sends is checked in
// truckinglogic.ts and put on the page as plain text (textContent) only; the window never receives an article's
// address: an item opens by its id, in the News tab's own item view. The one link is the diesel price's credit, and
// only when it is https.

import { api } from "../api";
import { bus } from "../bus";
import { todayOf } from "../marketlogic";
import { isNewsId } from "../newslogic";
import { engineNow } from "../clock";
import {
  blockWanted, cleanTrucking, DIESEL_MISSING_WORDS, dieselWords, EMPTY_WORDS, FOLD_TIP, foldWords, moreWords,
  noteWords, REFRESH_MS, RETRY_MS, ROWS_ASKED, ROWS_FIRST, statusWords, TITLE_WORDS, truckingOn,
} from "../truckinglogic";
import type { Trucking, TruckingOn } from "../truckinglogic";
import { byId, el, watch } from "./kit";
import { onDock } from "./newstabs";
import { setTip } from "./tooltip";
import { itemRow } from "./watchedareas";

export interface TruckingView {
  /** Is the block on show now (the panel says so whenever that may have changed). */
  setShown(shown: boolean): void;
  /** Does the block hold this item now (an item opened from here is still "in the news")? */
  holds(id: string): boolean;
  /** The item's severity, when the block holds it (an item read is read at its severity). */
  severityOf(id: string): number | undefined;
}

function made<K extends keyof HTMLElementTagNameMap>(tag: K, id: string, className = "", text = ""): HTMLElementTagNameMap[K] {
  const node = el(tag, className, text);
  node.id = id;
  return node;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

/** A link that opens outside the window: target=_blank is handed to the PC's own browser. */
function outsideLink(words: string, address: string): HTMLAnchorElement {
  const link = el("a", "", words);
  link.href = address;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

export function initTrucking(): TruckingView {
  const root = byId("newspanel-trucking");
  const itemView = byId("newspanel-item");
  const head = made("div", "newspanel-trucking-head", "news-trucking-top");
  const title = made("h3", "newspanel-trucking-title", "", TITLE_WORDS);
  root.setAttribute("aria-labelledby", title.id);
  const fold = made("button", "newspanel-trucking-fold", "news-trucking-fold");
  fold.type = "button";
  fold.setAttribute("aria-expanded", "false");
  setTip(fold, FOLD_TIP);
  head.append(title, fold);
  // Under the heading, outside the folded part: looking, not answering, or out of date (statusWords). Seen and
  // announced while the stories are folded, and with only the diesel price on. Emptied, never hidden.
  const status = made("p", "newspanel-trucking-status", "news-trucking-small");
  status.setAttribute("role", "status");
  const diesel = made("p", "newspanel-trucking-diesel", "news-trucking-diesel");
  const dieselValue = made("span", "newspanel-trucking-diesel-value", "news-trucking-diesel-value");
  const dieselChange = made("span", "newspanel-trucking-diesel-change", "news-trucking-diesel-change");
  const dieselCredit = made("span", "newspanel-trucking-diesel-credit", "news-trucking-diesel-credit");
  diesel.append(dieselValue, dieselChange, dieselCredit);
  diesel.hidden = true;
  const body = made("div", "newspanel-trucking-body", "news-trucking-body");
  fold.setAttribute("aria-controls", body.id);
  body.hidden = true;
  const list = made("ul", "newspanel-trucking-list", "news-trucking-list");
  const more = made("button", "newspanel-trucking-more", "news-trucking-more");
  more.type = "button";
  more.hidden = true;
  // Always in the page while the block is open (emptied, never hidden), so that "no stories" is announced.
  const empty = made("p", "newspanel-trucking-empty", "news-trucking-small");
  empty.setAttribute("role", "status");
  const note = made("p", "newspanel-trucking-note", "news-trucking-note");
  body.append(list, more, empty, note);
  root.replaceChildren(head, status, diesel, body);

  let shown = false;
  let layerOn = false;
  /** Goes up when the layer goes off: answers still on their way are dropped. */
  let turn = 0;
  let asked = 0;
  let asking = false;
  let askedAt = -Infinity;
  let refreshTimer = 0;
  let held: Trucking | null = null;
  let failed = false;
  let heldRev = -1;
  let open = false;
  let all = false;
  let sources: TruckingOn = { stories: [], diesel: false };
  let sourcesKey = "";
  /** The item opened from this block: back from it, the keyboard returns to its row here. */
  let openedFrom: string | null = null;
  let rowsKey = "";

  /** Shown when the panel wants it and at least one US trucking source is on. */
  const visible = (): boolean => shown && layerOn && blockWanted(sources);

  function show(): void {
    root.hidden = !visible();
    if (root.hidden) return;
    const rows = held?.rows ?? [];
    setText(status, statusWords(held !== null, failed));
    // The diesel line: only while its source is on.
    diesel.hidden = !sources.diesel;
    if (sources.diesel) {
      const figure = held?.diesel ?? null;
      if (figure) {
        const said = dieselWords(figure, todayOf(engineNow() * 1000));
        setText(dieselValue, said.line);
        setText(dieselChange, said.change);
        dieselChange.hidden = said.change === "";
        dieselChange.dataset.direction = said.direction;
        diesel.dataset.age = figure.age;
        const who = figure.source || "EIA";
        const key = `${who}|${figure.credit_link ?? ""}`;
        if (dieselCredit.dataset.key !== key) {
          dieselCredit.dataset.key = key;
          dieselCredit.replaceChildren(figure.credit_link ? outsideLink(who, figure.credit_link) : who);
        }
        dieselCredit.hidden = false;
        setTip(diesel, said.tip);
      } else {
        setText(dieselValue, held ? DIESEL_MISSING_WORDS : "");
        setText(dieselChange, "");
        dieselChange.hidden = true;
        dieselCredit.hidden = true;
        delete diesel.dataset.age;
        setTip(diesel, "");
        diesel.hidden = held === null;
      }
    }
    // The stories, folded at first.
    const storiesOn = sources.stories.length > 0;
    fold.hidden = !storiesOn;
    setText(fold, foldWords(held === null ? null : rows.length, open));
    fold.setAttribute("aria-expanded", String(open && storiesOn));
    body.hidden = !open || !storiesOn;
    const showing = all ? rows : rows.slice(0, ROWS_FIRST);
    const key = JSON.stringify(showing.map((row) => [row.id, row.title, row.read, row.source, row.also]));
    if (key !== rowsKey) {
      rowsKey = key;
      const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
        ? document.activeElement.closest<HTMLElement>("[data-news]")?.dataset.news : undefined;
      list.replaceChildren(...showing.map((row) => itemRow(row)));
      if (focused && isNewsId(focused)) list.querySelector<HTMLElement>(`[data-news="${focused}"]`)?.focus({ preventScroll: true });
    }
    list.hidden = showing.length === 0;
    const moreSaid = moreWords(rows.length, all);
    setText(more, moreSaid);
    more.hidden = moreSaid === "";
    setText(empty, held !== null && rows.length === 0 ? EMPTY_WORDS : "");
    setText(note, noteWords(sources.stories));
  }

  async function load(): Promise<void> {
    if (!visible() || asking) return;
    clearTimeout(refreshTimer);
    refreshTimer = 0;
    asking = true;
    const mine = turn, mineAsked = ++asked;
    askedAt = performance.now();
    const rev = bus.latest("news")?.rev ?? 0;
    let answer: unknown;
    let refused = false;
    try {
      answer = await api.getTruckingNews(ROWS_ASKED);
    } catch (error) {
      console.warn("could not read the US trucking news", error);
      refused = true;
    }
    asking = false;
    if (mine !== turn || mineAsked !== asked) return;
    const clean = refused ? null : cleanTrucking(answer);
    if (refused || clean === null) {
      failed = true;
      show();
      later(RETRY_MS);
      return;
    }
    failed = false;
    if (!clean.on) {
      // The engine has not started the layer yet: asked again in a moment.
      later(RETRY_MS);
      return;
    }
    held = clean;
    heldRev = rev;
    show();
    // The news moved on while the engine was answering: once more.
    if ((bus.latest("news")?.rev ?? 0) !== heldRev) refreshSoon();
  }

  function later(ms: number): void {
    clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => {
      refreshTimer = 0;
      void load();
    }, ms);
  }

  function refreshSoon(): void {
    if (refreshTimer) return;
    later(Math.max(0, REFRESH_MS - (performance.now() - askedAt)));
  }

  function openItem(id: string): void {
    openedFrom = id;
    bus.emit("news:select", { id, from: "list" });
    document.getElementById("newsitem-back")?.focus({ preventScroll: true });
  }

  fold.addEventListener("click", () => {
    open = !open;
    if (!open) all = false;
    show();
  });
  more.addEventListener("click", () => {
    all = !all;
    show();
    more.focus({ preventScroll: true });
  });
  list.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const id = target?.closest<HTMLElement>("[data-news]")?.dataset.news;
    if (id && isNewsId(id)) openItem(id);
  });

  watch("state", (state) => {
    const on = state.layers.news === true;
    const next = truckingOn(state.sources, state.settings.news_off, state.settings.news_on);
    const key = JSON.stringify(next);
    const switched = key !== sourcesKey;
    sources = next;
    sourcesKey = key;
    if (on !== layerOn) {
      layerOn = on;
      if (!on) {
        // The layer went off: nothing of the news is kept on the page.
        turn++;
        clearTimeout(refreshTimer);
        refreshTimer = 0;
        asking = false;
        held = null;
        failed = false;
        heldRev = -1;
        open = all = false;
        openedFrom = null;
        rowsKey = "";
        list.replaceChildren();
      }
    }
    show();
    // A source switched in Settings: read again at once (the engine has its switches already).
    if (switched && visible() && held !== null) {
      turn++;
      asking = false;
      void load();
    } else if (visible() && held === null && !asking && !refreshTimer) void load();
  });
  bus.on("news", (brief) => {
    if (!visible() || brief.rev === heldRev) return;
    refreshSoon();
  });
  // Back from an item opened here: the keyboard comes back to its row in the block, after the panel has done its own
  // (it would put it on the same item in the list below, and scroll there).
  onDock((now, before) => {
    if (now.item === before.item) return;
    if (openedFrom !== null && before.item === openedFrom && now.item === null) {
      const id = openedFrom;
      openedFrom = null;
      const active = document.activeElement;
      if (active instanceof HTMLElement && itemView.contains(active)) active.blur();
      queueMicrotask(() => list.querySelector<HTMLElement>(`[data-news="${id}"]`)?.focus({ preventScroll: false }));
    } else if (now.item !== openedFrom) openedFrom = null;
  });

  show();
  return {
    setShown(next: boolean): void {
      if (next === shown) return;
      shown = next;
      show();
      if (!visible()) {
        clearTimeout(refreshTimer);
        refreshTimer = 0;
        return;
      }
      if (held === null || (bus.latest("news")?.rev ?? 0) !== heldRev) void load();
    },
    holds(id: string): boolean {
      return held?.rows.some((row) => row.id === id) ?? false;
    },
    severityOf(id: string): number | undefined {
      return held?.rows.find((row) => row.id === id)?.severity;
    },
  };
}
