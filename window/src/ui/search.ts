// The search box in the top strip: finds a ship or a plane transmitting now by
// its name, call sign, IMO or MMSI number, registration or ICAO address, and
// takes the map to it. It also finds places of the place lists on this PC and
// reads a typed position; choosing one shows it on the map with "place:show".
// The rules are in docs/ARCHITECTURE.md, "Search" and "Place search"; the
// reckoning (normalising, checking answers, the order of the rows, words) is in
// searchlogic.ts.
//
// The box is always open in the top bar, right after the app's name (stage R1).
// The LIST opens under it, over the map, while the keyboard is in the box
// (#search[data-open="true"]); one Esc closes the list, keeps the text and gives
// the keyboard back; the cross empties the box. The keyboard stays in the box
// while the list is open (the rows are pointed at with aria-activedescendant),
// and every fact of a result is put on the page as plain text. A ship's or a
// plane's row has a star: it adds it to Favourites or takes it out, without
// choosing the row.
//
// adsb.fi is asked about a plane only through the engine, only when the
// engine offers it, only after the text has stood still for 700 ms, and only
// once per text (one retry after "busy"): never in a loop.

import { api } from "../api";
import { bus } from "../bus";
import { compileFilter } from "../filterlogic";
import { compilePlaneFilter } from "../planefilterlogic";
import { classColour } from "../palette";
import type { SearchAnswer, SearchPlace, SearchPosition, SearchResult } from "../protocol";
import {
  ageWords, ASK_AFTER_MS, BUSY_AGAIN_MS, choiceRows, cleanAnswer, factParts, HIDDEN_WORDS, hiddenByFilter, layoutRows,
  longEnough, moveChoice, nameMatched, newRemoteBook, normalise, noteAsked, noteRemoteAnswer, noteRetried, placeFacts,
  placeNameMatched, placeShowOf, placeWhere, positionFacts, positionShowOf, positionWords, queryOf, REMOTE_AFTER_MS, statusWords, titleOf,
  wantsBusyRetry, wantsRemote, whereWords,
} from "../searchlogic";
import type { ChoiceRow, ListRow } from "../searchlogic";
import { toggleFavourite } from "./commands";
import { byId, el, icon } from "./kit";
import { setTip } from "./tooltip";

/** The ages in the list are written again this often while it is open. */
const AGES_EVERY_MS = 5000;

let openBox: () => void = () => { /* not ready yet */ };
let closeBox: (giveBack?: boolean) => boolean = () => false;

/** Puts the keyboard in the find box, its text chosen, and opens its list ("/", Ctrl+F, or the magnifier). */
export function openSearch(): void {
  openBox();
}

/**
 * Closes the find list and gives the keyboard back to where it came from; the text stays. True when the list
 * was open or the keyboard was in the box.
 */
export function closeSearch(): boolean {
  return closeBox();
}

export function initSearch(): void {
  const root = byId("search");
  const opener = byId<HTMLButtonElement>("search-open");
  const input = byId<HTMLInputElement>("search-input");
  const clear = byId<HTMLButtonElement>("search-close");
  const status = byId("search-status");
  const list = byId<HTMLUListElement>("search-results");

  /** The answer on show, and when (window clock, seconds) it came. */
  let answer: SearchAnswer | null = null;
  let answerAt = 0;
  /** The key (normalised text) the answer on show is for. */
  let answerKey = "";
  let failed = false;
  let looking = false;
  /** A remote lookup for the text on show is planned (its timer runs). */
  let willLook = false;
  let missed = false;
  let chosen = -1;
  /** Goes up with every change of the text: late answers of an earlier one are dropped. */
  let turn = 0;
  let askTimer = 0;
  let remoteTimer = 0;
  let agesTimer = 0;
  let lastKeyAt = 0;
  let asking: AbortController | null = null;
  let remoteAsking: AbortController | null = null;
  const book = newRemoteBook();
  /** Where the keyboard was before the box opened: it goes back there. */
  let cameFrom: HTMLElement | null = null;
  /** The ship filter in force: a ship it hides is marked in the list. */
  let judge = compileFilter(bus.latest("ship-filter:set") ?? {});
  /** The plane filter in force: a plane it hides is marked the same way. */
  let planeJudge = compilePlaneFilter(bus.latest("plane-filter:set") ?? {});

  const isOpen = (): boolean => root.dataset.open === "true";
  /** The list as shown: ships and planes, places, a typed position, headings and notes ("Place search"). */
  const listRows = (): ListRow[] => (answer && answerKey === normalise(input.value) ? layoutRows(answer) : []);
  /** The rows the keys walk, numbered as their ids ("search-r-<n>"). */
  const choices = (): ChoiceRow[] => choiceRows(listRows());

  function showStatus(): void {
    const text = input.value;
    const words = statusWords({
      text, answer: answerKey === normalise(text) ? answer : null, failed, looking, willLook, missed,
    });
    if (status.textContent !== words) status.textContent = words;
    status.hidden = words === "";
  }

  function rowOf(result: SearchResult, index: number): HTMLLIElement {
    const row = el("li", "search-result");
    row.id = `search-r-${index}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(index === chosen));
    row.dataset.id = result.id;
    row.dataset.kind = result.kind === 1 ? "plane" : "ship";
    row.dataset.from = result.from;
    const sign = icon(result.kind === 1 ? "plane" : "ship");
    sign.classList.add("search-icon");
    const [r, g, b] = classColour(result.kind, result.cls);
    sign.style.color = `rgb(${r}, ${g}, ${b})`;
    const name = el("span", "search-name", titleOf(result));
    if (nameMatched(result)) name.classList.add("is-match");
    const facts = el("span", "search-facts");
    factParts(result).forEach((part, n) => {
      if (n > 0) facts.append(" · ");
      facts.append(part.matched ? el("b", "", part.text) : part.text);
    });
    const where = el("span", "search-where", whereWords(result));
    const age = el("span", "search-age", ageOf(result));
    age.dataset.ts = String(result.ts);
    row.append(sign, name, facts);
    // Still found, but not on the map: choosing it shows it while it is tracked.
    if (hiddenByFilter(result, judge, planeJudge)) {
      row.dataset.hidden = "true";
      row.append(el("span", "search-hidden", HIDDEN_WORDS));
    }
    row.append(where, age);
    if (result.from === "remote") row.append(el("span", "search-remote", "found at adsb.fi"));
    row.append(starOf(result));
    return row;
  }

  /** The row's star: adds the ship or plane to Favourites, or takes it out, without choosing the row. */
  function starOf(result: SearchResult): HTMLButtonElement {
    const star = el("button", "search-star");
    star.type = "button";
    // The list is walked with the arrow keys (aria-activedescendant): the star is for the mouse; the keyboard
    // stars from the details panel (*).
    star.tabIndex = -1;
    star.dataset.star = result.id;
    star.dataset.name = titleOf(result);
    star.append(icon("star"));
    markStar(star, bus.latest("favourites")?.starred.includes(result.id) ?? false);
    return star;
  }

  function markStar(star: HTMLElement, on: boolean): void {
    const name = star.dataset.name ?? "";
    const words = on ? `Remove ${name} from Favourites` : `Add ${name} to Favourites`;
    star.setAttribute("aria-pressed", String(on));
    star.setAttribute("aria-label", words);
    if (star.dataset.tip !== words) setTip(star, words);
  }

  /** A row that can be chosen and is no ship or plane: a place or a typed position. */
  function optionOf(className: string, index: number): HTMLLIElement {
    const row = el("li", className);
    row.id = `search-r-${index}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(index === chosen));
    return row;
  }

  function placeRowOf(place: SearchPlace, index: number): HTMLLIElement {
    const row = optionOf("search-place", index);
    row.dataset.id = place.id;
    row.dataset.kind = place.kind;
    row.dataset.group = String(place.group);
    const sign = icon("locate");
    sign.classList.add("search-icon");
    const name = el("span", "search-name", place.name);
    if (placeNameMatched(place)) name.classList.add("is-match");
    const facts = el("span", "search-facts");
    placeFacts(place, answer?.key ?? "").forEach((part, n) => {
      if (n > 0) facts.append(" · ");
      facts.append(part.matched ? el("b", "", part.text) : part.text);
    });
    row.append(sign, name, facts);
    const where = placeWhere(place);
    if (where) row.append(el("span", "search-where", where));
    return row;
  }

  function positionRowOf(position: SearchPosition, index: number): HTMLLIElement {
    const row = optionOf("search-position", index);
    const sign = icon("center");
    sign.classList.add("search-icon");
    row.append(sign, el("span", "search-name", positionWords(position.lat, position.lon)),
      el("span", "search-facts", positionFacts(position)));
    return row;
  }

  /** A section's heading: words only, never chosen; the options under it are described by it. */
  function wordsRowOf(className: string, words: string): HTMLLIElement {
    const row = el("li", className, words);
    row.setAttribute("role", "presentation");
    return row;
  }

  /** How old a position is, on the engine's clock (the answer's `now`, carried on). */
  function ageOf(result: Pick<SearchResult, "ts">): string {
    if (!answer || !result.ts) return "";
    return ageWords(answer.now + (Date.now() / 1000 - answerAt) - result.ts);
  }

  function showList(): void {
    const shown = listRows();
    if (chosen >= choiceRows(shown).length) chosen = -1;
    let n = 0;
    let heads = 0;
    /** The heading over the options that follow: each option is described by it ("Places"). */
    let section: string | null = null;
    list.replaceChildren(...shown.map((row) => {
      if (row.type === "head") {
        const head = wordsRowOf("search-head", row.words);
        head.id = section = `search-h-${heads++}`;
        return head;
      }
      const option = row.type === "craft" ? rowOf(row.result, n++)
        : row.type === "place" ? placeRowOf(row.place, n++) : positionRowOf(row.position, n++);
      if (section) option.setAttribute("aria-describedby", section);
      return option;
    }));
    // Open only with something to choose (a screen reader is told "expanded" with no option else).
    list.hidden = !isOpen() || n === 0;
    input.setAttribute("aria-expanded", String(!list.hidden));
    markChosen();
    showStatus();
  }

  function markChosen(): void {
    for (const row of list.children) {
      if (row.getAttribute("role") !== "option") continue;
      const selected = row.id === `search-r-${chosen}`;
      row.setAttribute("aria-selected", String(selected));
      if (selected) (row as HTMLElement).scrollIntoView({ block: "nearest" });
    }
    if (chosen >= 0) input.setAttribute("aria-activedescendant", `search-r-${chosen}`);
    else input.removeAttribute("aria-activedescendant");
  }

  function refreshAges(): void {
    for (const age of list.querySelectorAll<HTMLElement>(".search-age")) {
      const words = ageOf({ ts: Number(age.dataset.ts) });
      if (age.textContent !== words) age.textContent = words;
    }
  }

  /** Asks the engine. `remote`: also at adsb.fi (only when the engine offered it). */
  async function ask(remote: boolean): Promise<void> {
    const text = queryOf(input.value);
    const key = normalise(text);
    if (key.length < 2) return;
    const mine = turn;
    const control = new AbortController();
    if (remote) {
      remoteAsking?.abort();
      remoteAsking = control;
      looking = true;
    } else {
      asking?.abort();
      asking = control;
    }
    showStatus();
    let raw: unknown;
    try {
      raw = await api.search(text, remote, control.signal);
    } catch (error) {
      if (control.signal.aborted || mine !== turn) return;
      console.warn("the search was not answered", error);
      if (remote) looking = false;
      else failed = true;
      showStatus();
      return;
    } finally {
      if (remote && remoteAsking === control) remoteAsking = null;
      if (!remote && asking === control) asking = null;
    }
    // Only the answer to the text now in the box is shown.
    if (mine !== turn || key !== normalise(input.value)) return;
    if (remote) looking = false;
    const checked = cleanAnswer(raw);
    if (!checked) {
      failed = true;
      showStatus();
      return;
    }
    failed = false;
    if (remote) noteRemoteAnswer(book, { ...checked, key: checked.key || key });
    answer = checked;
    answerAt = Date.now() / 1000;
    answerKey = key;
    planRemote(checked);
    showList();
  }

  /** After an answer: perhaps one question to adsb.fi, once the text has stood still. */
  function planRemote(checked: SearchAnswer): void {
    clearTimeout(remoteTimer);
    willLook = false;
    const key = checked.key || normalise(input.value);
    const now = performance.now();
    if (wantsRemote(book, { ...checked, key }, now)) {
      const wait = Math.max(0, lastKeyAt + REMOTE_AFTER_MS - now);
      const mine = turn;
      willLook = true;
      remoteTimer = window.setTimeout(() => {
        willLook = false;
        if (mine !== turn || !isOpen()) return;
        noteAsked(book, key, performance.now());
        void ask(true);
      }, wait);
    } else if (wantsBusyRetry(book, { ...checked, key }, now)) {
      const mine = turn;
      willLook = true;
      remoteTimer = window.setTimeout(() => {
        willLook = false;
        if (mine !== turn || !isOpen()) return;
        noteRetried(book, key, performance.now());
        void ask(true);
      }, BUSY_AGAIN_MS);
    }
  }

  function changed(): void {
    clear.hidden = input.value === "";
    turn++;
    lastKeyAt = performance.now();
    missed = false;
    failed = false;
    looking = false;
    willLook = false;
    chosen = -1;
    clearTimeout(askTimer);
    clearTimeout(remoteTimer);
    asking?.abort();
    remoteAsking?.abort();
    if (!longEnough(input.value)) {
      answer = null;
      answerKey = "";
      showList();
      return;
    }
    showList();
    askTimer = window.setTimeout(() => void ask(false), ASK_AFTER_MS);
  }

  function choose(index: number): void {
    const row = choices()[index];
    if (!row) return;
    // The keyboard goes to the page, not back to the Search button: given back to
    // the button after a key press, its tooltip opened and stayed over the alert
    // banner (REVIEWED). The map now follows what was chosen; Esc lets it go.
    const hadKeyboard = root.contains(document.activeElement);
    closeBox(false);
    if (hadKeyboard) (document.activeElement as HTMLElement | null)?.blur();
    if (row.type === "craft") {
      const { result } = row;
      bus.emit("search:go", { id: result.id, kind: result.kind, lat: result.lat, lon: result.lon });
    } else {
      // A place or a typed position: shown on the map with the shared action, like a
      // ship's destination but with no ship (docs/ARCHITECTURE.md, "Place search").
      bus.emit("place:show", row.type === "place" ? placeShowOf(row.place) : positionShowOf(row.position));
    }
  }

  /** Opens the list under the box (the keyboard is in the box): the text kept is asked about again. */
  function openList(from: EventTarget | null): void {
    if (isOpen()) return;
    // The keyboard goes back here when the list closes with Esc.
    cameFrom = from instanceof HTMLElement && from !== document.body && !root.contains(from) ? from : null;
    root.dataset.open = "true";
    opener.setAttribute("aria-expanded", "true");
    clearInterval(agesTimer);
    agesTimer = window.setInterval(refreshAges, AGES_EVERY_MS);
    // The last answer may be old: what transmits changes. Ask again for the text kept.
    if (longEnough(input.value)) changed();
    else showList();
  }

  openBox = () => {
    const active = document.activeElement;
    // (Focusing the box opens the list, below; from where the keyboard was.)
    input.focus({ preventScroll: true });
    openList(active);
    input.select();
  };

  closeBox = (giveBack = true) => {
    const hadKeyboard = root.contains(document.activeElement);
    if (!isOpen() && !hadKeyboard) return false;
    root.dataset.open = "false";
    opener.setAttribute("aria-expanded", "false");
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    clearTimeout(askTimer);
    clearTimeout(remoteTimer);
    clearInterval(agesTimer);
    asking?.abort();
    looking = false;
    willLook = false;
    const back = cameFrom;
    cameFrom = null;
    if (giveBack && hadKeyboard) {
      if (back?.isConnected) back.focus({ preventScroll: true });
      else (document.activeElement as HTMLElement | null)?.blur();
    }
    return true;
  };

  input.addEventListener("input", changed);
  input.addEventListener("keydown", (event) => {
    const count = choices().length;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        chosen = moveChoice(chosen, count, event.key === "ArrowDown" ? 1 : -1);
        markChosen();
        break;
      case "Enter":
        event.preventDefault();
        if (count > 0) choose(chosen >= 0 ? chosen : 0);
        break;
      case "Escape":
        // The box's own: nothing else of Esc's order happens.
        event.preventDefault();
        event.stopPropagation();
        closeBox();
        break;
      default:
    }
  });
  // The box keeps the keyboard while a row is clicked.
  list.addEventListener("mousedown", (event) => event.preventDefault());
  list.addEventListener("click", (event) => {
    // The star stars (or unstars), and the row is not chosen.
    const star = event.target instanceof Element ? event.target.closest<HTMLElement>(".search-star") : null;
    if (star) {
      event.preventDefault();
      event.stopPropagation();
      if (star.dataset.star) void toggleFavourite(star.dataset.star);
      return;
    }
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="option"]') : null;
    if (!row) return;
    choose(Number(row.id.replace("search-r-", "")));
  });
  // The stars follow the engine's word on what is starred.
  bus.on("favourites", ({ starred }) => {
    for (const star of list.querySelectorAll<HTMLElement>(".search-star")) {
      markStar(star, starred.includes(star.dataset.star ?? ""));
    }
  });
  list.addEventListener("mousemove", (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="option"]') : null;
    const index = row ? Number(row.id.replace("search-r-", "")) : -1;
    if (row && index !== chosen) {
      chosen = index;
      markChosen();
    }
  });
  opener.addEventListener("click", () => openBox());
  // The keyboard in the box (a click, Tab) opens the list; typing does too, should it have been closed.
  input.addEventListener("focus", (event) => openList(event.relatedTarget));
  input.addEventListener("input", () => openList(null));
  // The keyboard gone elsewhere (Tab, a click on a button) closes the list; the text stays. (While the window
  // itself is away the box keeps the keyboard: nothing closes then.)
  root.addEventListener("focusout", () => {
    queueMicrotask(() => {
      if (isOpen() && !root.contains(document.activeElement)) closeBox(false);
    });
  });
  // The cross empties the box and leaves the keyboard in it.
  clear.addEventListener("click", () => {
    input.value = "";
    input.focus({ preventScroll: true });
    changed();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && event.target !== input) {
      event.preventDefault();
      event.stopPropagation();
      closeBox();
    }
  });
  // A click anywhere outside the box closes the list (the keyboard stays where the click put it).
  document.addEventListener("pointerdown", (event) => {
    if (isOpen() && event.target instanceof Node && !root.contains(event.target)) closeBox(false);
  }, true);

  // The map side could not find what was chosen: say so where it was chosen.
  bus.on("search:missed", () => {
    openBox();
    missed = true;
    showStatus();
  });
  // A new ship filter changes which rows say "hidden by your filter".
  bus.on("ship-filter:set", (filter) => {
    judge = compileFilter(filter);
    if (isOpen()) showList();
  });
  bus.on("plane-filter:set", (filter) => {
    planeJudge = compilePlaneFilter(filter);
    if (isOpen()) showList();
  });
  // A layer switched on or off changes what can be found: the list on show is asked again.
  let layersKey = "";
  bus.on("state", (state) => {
    const key = `${state.layers.ships}${state.layers.planes}`;
    if (key === layersKey) return;
    const first = layersKey === "";
    layersKey = key;
    if (!first && isOpen() && longEnough(input.value)) changed();
  });

  showStatus();
}
