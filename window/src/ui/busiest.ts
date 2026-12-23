// The News tab's "Busiest places" view (docs/ARCHITECTURE.md, "Busiest places in the news"): the places
// with the most separate stories held of the last 24 hours, each with its count, a dot in the news colour
// of its most serious story, and its newest headline. The engine counts (it holds every story of the 24
// hours); this asks it, draws the list, and on a click shows that place's news in the list and on the map.
//
// It asks only while the view is in front (the News tab in front, the layer on, the view chosen and no
// area's or place's news on show): when the news changes (`rev` of the "news" message, at most every 5
// seconds), when the topics change (once the engine has them: it reads the setting `news_topics_off`
// itself, which this window saves half a second after a tick), and every 60 seconds (the 24 hours slide
// on with no change at all).
// One ask at a time; a late answer of an earlier turn is dropped. The list is rebuilt only when what it
// says has changed, and the keyboard stays on the row it was on.
//
// Everything in it is put on the page as plain text (textContent). Nothing of it is an address.
//
// Busy places on the map (docs/ARCHITECTURE.md, "Busy places on the map"): each row has a Watch button, which offers
// the place's box to Watched areas ("areas:offer"; it asks for a name there), and a ring's count tag clicked on the
// map opens a place's news through openPlace (the News tab puts this view in front first).

import { api } from "../api";
import { bus } from "../bus";
import {
  BUSY_NOTE, BUSY_SHOWN, busyKey, cleanBusiest, countWords, emptyWords, footWords, isBusyKey, placeCountWords,
  placeName, rowLabel, theName,
} from "../busiestlogic";
import type { Busiest, BusyPlace } from "../busiestlogic";
import { engineNow } from "../clock";
import { watchActionOf, WATCH_TIP, WATCH_WORDS, watchLabel } from "../busymaplogic";
import type { OpenablePlace } from "../busymaplogic";
import { cleanArea, newsAge } from "../newslogic";
import { NEWS_TAGS } from "../protocol";
import { byId, el } from "./kit";
import { dockNow, newsInFront } from "./newstabs";
import { topicsOff } from "./newstopics";

/** After an ask that failed. */
const RETRY_MS = 4000;
/** The 24 hours slide on: asked again this often while the view is in front. */
const AGAIN_MS = 60 * 1000;
/** How long a word about a click that came to nothing stays. */
const SAID_MS = 4000;
/** The rows' tooltips and screen-reader words follow their ages (as the panel's ages do). */
const LABELS_MS = 20 * 1000;

export interface BusyView {
  /** Is the view in front now (the panel says so whenever that may have changed). */
  setShown(shown: boolean): void;
  /** The view was left for the newest news, or the layer went off: "More places" folds again. */
  leave(): void;
  /** Back from a place's news: the keyboard goes to that place's row, if it is still in the list. */
  focusPlace(key: string): void;
  /** A ring's count tag was clicked on the map: that place's news, as a click on its row gives (the view in front). */
  openPlace(place: OpenablePlace): Promise<void>;
}

export function initBusiest(): BusyView {
  const list = byId<HTMLOListElement>("newspanel-busiest-list");
  const empty = byId("newspanel-busiest-empty");
  const more = byId<HTMLButtonElement>("newspanel-busiest-more");
  const foot = byId("newspanel-busiest-foot");
  const said = byId("newspanel-busiest-said");
  byId("newspanel-busiest-note").textContent = BUSY_NOTE;

  let shown = false;
  let answer: Busiest | null = null;
  let loaded = false;
  let failed = false;
  let asking = false;
  /** Something asked for a new count while one was on its way: ask once more when it comes. */
  let again = false;
  /** Goes up when the view is put away or the layer goes off: an answer still on its way is then dropped. */
  let turn = 0;
  /** The `rev` of the news the count on show was made for. */
  let heldRev = -1;
  /** The topics the engine had unticked when the count on show was asked for (its settings, as the window last heard). */
  let askedTopics = "";
  let retryTimer = 0;
  let saidTimer = 0;
  let clickTurn = 0;
  /** "More places" was pressed: every place sent is shown until the view is left. */
  let all = false;
  let listKey = "";
  /**
   * Back from a place's news before a fresh list was here: the keyboard goes to its row once it is, if it is still
   * where it was left (on nothing, or on `wantFallback`, the first row of the older list).
   */
  let wantFocus: string | null = null;
  let wantFallback: HTMLElement | null = null;

  const wantedRev = (): number => bus.latest("news")?.rev ?? 0;
  const engineTopics = (): string => JSON.stringify(bus.latest("state")?.settings.news_topics_off ?? []);

  function say(words: string, lasting = 0): void {
    clearTimeout(saidTimer);
    if (said.textContent !== words) said.textContent = words;
    if (lasting) saidTimer = window.setTimeout(() => say(""), lasting);
  }

  async function ask(): Promise<void> {
    if (!shown) return;
    if (asking) {
      again = true;
      return;
    }
    clearTimeout(retryTimer);
    asking = true;
    again = false;
    const mine = turn, rev = wantedRev(), topics = engineTopics();
    let got: Busiest | null = null;
    let refused = false;
    try {
      got = cleanBusiest(await api.getBusiest());
    } catch (error) {
      console.warn("could not read the busiest places", error);
      refused = true;
    }
    asking = false;
    if (mine !== turn) {
      if (shown) void ask();
      return;
    }
    if (refused || got === null) {
      failed = true;
      draw();
      retryTimer = window.setTimeout(() => void ask(), RETRY_MS);
      return;
    }
    failed = false;
    if (!got.on) {
      // The switch was flipped a moment ago and the engine has not caught up: ask again soon.
      retryTimer = window.setTimeout(() => void ask(), RETRY_MS);
      draw();
      return;
    }
    answer = got;
    loaded = true;
    heldRev = rev;
    askedTopics = topics;
    draw();
    if (again || heldRev !== wantedRev() || askedTopics !== engineTopics()) void ask();
    // A fresh list came: the place's row was found in it or is not there.
    else wantFocus = wantFallback = null;
  }

  function rowOf(place: BusyPlace): HTMLLIElement {
    const line = el("li", "busy-line");
    const choose = el("button", "busy-row");
    choose.type = "button";
    choose.dataset.place = place.key;
    choose.dataset.severity = String(place.severity);
    choose.dataset.kind = place.kind;
    const dot = el("span", "busy-dot");
    dot.setAttribute("aria-hidden", "true");
    choose.append(dot, el("span", "busy-name", placeName(place)), el("span", "busy-count", countWords(place.count)));
    let age = "";
    if (place.newest) {
      age = newsAge(engineNow() - place.newest.published);
      const ageSpan = el("span", "news-age", age);
      ageSpan.dataset.published = String(place.newest.published);
      choose.append(el("span", "busy-headline", place.newest.title), ageSpan);
    }
    const label = rowLabel(place, age);
    choose.setAttribute("aria-label", label);
    choose.dataset.tip = label;
    // Watch this area: the place's box, offered to Watched areas.
    const watch = el("button", "busy-watch", WATCH_WORDS);
    watch.type = "button";
    watch.dataset.watch = place.key;
    watch.dataset.tip = WATCH_TIP;
    watch.setAttribute("aria-label", watchLabel(placeName(place)));
    line.append(choose, watch);
    return line;
  }

  /** Each row's tooltip and screen-reader words with the age its row shows now. */
  function relabel(): void {
    for (const row of list.querySelectorAll<HTMLElement>(".busy-row")) {
      const place = answer?.places.find((one) => one.key === row.dataset.place);
      if (!place) continue;
      const shownAge = row.querySelector<HTMLElement>(".news-age");
      const age = shownAge && place.newest ? newsAge(engineNow() - place.newest.published) : "";
      if (shownAge && shownAge.textContent !== age) shownAge.textContent = age;
      const label = rowLabel(place, age);
      if (row.getAttribute("aria-label") !== label) {
        row.setAttribute("aria-label", label);
        row.dataset.tip = label;
      }
    }
  }

  function draw(): void {
    const fetching = bus.latest("state")?.sources
      .some((source) => source.kind === "news" && source.state === "connecting") ?? false;
    const noTopics = topicsOff().length === NEWS_TAGS.length;
    const words = emptyWords({ loaded, failed, fetching, noTopics, answer });
    if (empty.textContent !== words) empty.textContent = words;
    empty.hidden = words === "";
    const places = words === "" && answer ? answer.places : [];
    const visible = all ? places : places.slice(0, BUSY_SHOWN);
    const key = JSON.stringify([busyKey(answer), all, words === ""]);
    if (key !== listKey) {
      listKey = key;
      // The keyboard stays on the button it was on: a row's own, or its Watch.
      const active = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
        ? document.activeElement : null;
      list.replaceChildren(...visible.map(rowOf));
      if (active?.dataset.watch) focusRow(active.dataset.watch, false, "watch");
      else if (active?.dataset.place) focusRow(active.dataset.place, false);
      if (wantFocus && loaded && words === "") {
        const key = wantFocus, fallback = wantFallback;
        wantFocus = wantFallback = null;
        const at = document.activeElement;
        // Only while the keyboard is where it was left: on nothing, or still on the row it fell back to.
        if (at === null || at === document.body || (fallback ? active === fallback : list.contains(at))) {
          if (!focusRow(key)) list.querySelector<HTMLElement>("[data-place]")?.focus();
        }
      }
    } else relabel();
    list.hidden = visible.length === 0;
    const rest = places.length - visible.length;
    more.hidden = rest <= 0;
    const moreWords = `More places (${rest})`;
    if (!more.hidden && more.textContent !== moreWords) more.textContent = moreWords;
    const footing = places.length && answer ? footWords(answer.stories, answer.placed) : "";
    if (foot.textContent !== footing) foot.textContent = footing;
    foot.hidden = footing === "";
  }

  function focusRow(key: string, scroll = true, which: "place" | "watch" = "place"): boolean {
    if (!isBusyKey(key)) return false;
    const row = [...list.querySelectorAll<HTMLElement>(`[data-${which}]`)].find((one) => one.dataset[which] === key);
    row?.focus({ preventScroll: !scroll });
    return row !== undefined;
  }

  /** A place was chosen in the list: its news in the list and on the map, and the map goes there. */
  function choose(key: string): void {
    const place = answer?.places.find((one) => one.key === key);
    if (place) void openPlace(place);
  }

  /** Watch on a place's row: its box offered to Watched areas, or why it cannot be. */
  function watchPlace(key: string): void {
    const place = answer?.places.find((one) => one.key === key);
    if (!place) return;
    const action = watchActionOf({ name: place.name, waters: place.kind === "waters", lat: place.lat, lon: place.lon,
      bbox: place.bbox });
    if ("refused" in action) {
      say(action.refused, SAID_MS);
      return;
    }
    say("");
    bus.emit("areas:offer", action.offer);
  }

  /**
   * A place's news in the list and on the map, and the map goes there, only while the view is still in front when
   * the engine answers (from a row; from the map the panel has put the view in front first, and the place need not
   * be in the list). An item opened or another tab chosen meanwhile wins: nothing is put away or moved.
   */
  async function openPlace(place: OpenablePlace): Promise<void> {
    const mine = ++clickTurn, turnNow = turn;
    const name = placeName(place);
    const called = theName(name, place.kind);
    say(`Reading the news of ${called}`);
    let raw: unknown = null;
    let gone = false;
    try {
      raw = await api.getBusyPlace(place.key);
    } catch (error) {
      gone = error instanceof Error && error.message.endsWith(" 404");
      if (!gone) console.warn("could not read a busiest place's news", error);
    }
    if (mine !== clickTurn || !dockNow().layerOn || turnNow !== turn || !shown) return;
    const found = gone ? null : cleanArea(raw);
    if (!found || found.rows.length === 0) {
      say(gone || found ? placeCountWords(0, called) : "The engine did not answer. Try again", SAID_MS);
      if (gone || found) {
        void ask();
        // The map's ring of it is out of date too.
        bus.emit("busy:stale", { key: place.key });
      }
      return;
    }
    say("");
    found.place = { key: place.key, name, kind: place.kind };
    // An item open goes back to the list, which now shows the place's items.
    if (bus.latest("news:select")) bus.emit("news:select", null);
    bus.emit("news:area", found);
    bus.emit("place:show", { lat: place.lat, lon: place.lon, label: name, sure: true, bbox: place.bbox });
  }

  list.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const watching = target?.closest<HTMLElement>("[data-watch]")?.dataset.watch;
    if (watching !== undefined) {
      if (isBusyKey(watching)) watchPlace(watching);
      return;
    }
    const key = target?.closest<HTMLElement>("[data-place]")?.dataset.place;
    if (key && isBusyKey(key)) choose(key);
  });
  more.addEventListener("click", () => {
    const first = BUSY_SHOWN;
    all = true;
    draw();
    // The keyboard goes on to the first place that was not shown.
    list.querySelectorAll<HTMLElement>("[data-place]")[first]?.focus();
  });

  bus.on("news", () => {
    if (shown && (!loaded || heldRev !== wantedRev())) void ask();
  });
  // A tick: "No topic is ticked" at once; the count follows when the engine has the setting (below).
  bus.on("news:topics", () => { if (shown) draw(); });
  bus.on("state", () => {
    if (!shown) return;
    draw();
    if (loaded && askedTopics !== engineTopics()) void ask();
  });
  window.setInterval(() => { if (shown && newsInFront() && dockNow().layerOn) void ask(); }, AGAIN_MS);
  window.setInterval(() => { if (shown) relabel(); }, LABELS_MS);

  return {
    setShown(next: boolean): void {
      if (next === shown) return;
      shown = next;
      if (!next) {
        // An ask on its way stays the one ask: its answer is dropped, and it asks again if the view is back.
        turn++;
        clearTimeout(retryTimer);
        say("");
        wantFocus = wantFallback = null;
        return;
      }
      draw();
      void ask();
    },
    leave(): void {
      all = false;
      wantFocus = wantFallback = null;
      if (!dockNow().layerOn) {
        // Nothing of the news is kept on the page while the layer is off.
        answer = null;
        loaded = failed = false;
        heldRev = -1;
        listKey = "";
        list.replaceChildren();
      }
    },
    focusPlace(key: string): void {
      wantFocus = wantFallback = null;
      if (focusRow(key)) return;
      // The list is still being counted (its answer was dropped while the place's news was on show), or an older list
      // is on show while a fresh one is asked for: the keyboard goes to the place's row once the fresh one is here.
      if (!loaded || !answer || asking) wantFocus = key;
      if (!loaded || !answer) return;
      const first = list.querySelector<HTMLElement>("[data-place]");
      first?.focus();
      if (wantFocus) wantFallback = first;
    },
    openPlace(place: OpenablePlace): Promise<void> {
      return openPlace(place);
    },
  };
}
