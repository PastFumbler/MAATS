// The Favourites list (docs/ARCHITECTURE.md, "Favourites (part 1)"): the ships and planes the user starred,
// each with its status in words (live, out of range, its layer off, hidden at its owner's request, or nothing
// recorded yet). It stands where the ship filter stands, beside the left toolbar; opening one closes the other.
// The toolbar's star button (it shares the Planes Filter row) and the key J open and close it; Esc closes it.
//
// While it is open the engine is asked every 5 seconds, and at once when the websocket says the stars changed;
// while it is closed nothing is asked. A row's button flies to a live one and tracks it, or shows where one was
// last seen; a hidden one has nothing to show. Every word is plain text.
//
// Part 2 ("Favourites (part 2)"): a row's trips button opens that favourite's trips and track in the list's own
// place (ui/favouritetrips.ts); "All favourites" brings the list back, and closing the list closes them too.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import {
  AWAY_TIP, BUTTON_TIP, PROBLEM_WORDS, buttonLabel, cleanFavourites, countWords, favName, keptWords, rowAction,
  sortFavourites, stateWords, unstarWords,
} from "../favouritelogic";
import { TRIPS_BUTTON_TIP, tripsButtonWords } from "../favouritetriplogic";
import type { Favourites } from "../protocol";
import { initFavouriteTrips } from "./favouritetrips";
import type { FavouriteTripsView } from "./favouritetrips";
import { byId, el, icon, watch } from "./kit";
import { openSettingsAtPart } from "./settings";
import { slidePanel } from "./slide";
import { setTip } from "./tooltip";

const ASK_MS = 5000;

let toggleImpl: (via: "key" | "click") => void = () => { /* not ready yet */ };
let closeImpl: () => boolean = () => false;
let latest: Favourites | null = null;
let isOpen = false;
let tripsView: FavouriteTripsView | null = null;

/** J: opens or closes the list. */
export function toggleFavourites(): void {
  toggleImpl("key");
}

/** Esc: closes the list if it is open. True if it was. */
export function closeFavourites(): boolean {
  return closeImpl();
}

/** For the tests (window.__maats.favourites): the last answer, the ids starred, whether the list is open. */
export const favouritesProbe = {
  list: (): Favourites | null => latest,
  starred: (): string[] => bus.latest("favourites")?.starred ?? [],
  open: (): boolean => isOpen,
  /** The favourite whose trips are open in the list, or null. */
  trips: (): string | null => tripsView?.openId() ?? null,
};

export function initFavourites(): void {
  const opener = byId<HTMLButtonElement>("favourites-open");
  const panel = byId("favourites");
  const count = byId("favourites-count");
  const problem = byId("favourites-problem");
  const empty = byId("favourites-empty");
  const list = byId<HTMLUListElement>("favourites-list");
  const close = byId<HTMLButtonElement>("favourites-close");
  const settings = byId<HTMLButtonElement>("favourites-settings");
  let timer = 0;
  let asking = false;
  let askedRev = -1;
  let byKeyboard = false;
  let back: HTMLElement | null = null;

  function setText(node: HTMLElement, text: string): void {
    if (node.textContent !== text) node.textContent = text;
  }

  /** The toolbar button's name and look: how many are starred. */
  function label(): void {
    const total = latest && isOpen ? latest.items.length : bus.latest("favourites")?.starred.length ?? 0;
    const words = buttonLabel(total);
    if (opener.getAttribute("aria-label") !== words) opener.setAttribute("aria-label", words);
    opener.dataset.some = String(total > 0);
  }

  /** Whether the layer of a favourite's kind is on now (the words of a row with nothing recorded yet). */
  function layerOn(fav: { kind: "ship" | "plane" }): boolean | undefined {
    const layers = bus.latest("state")?.layers;
    return layers ? layers[fav.kind === "ship" ? "ships" : "planes"] === true : undefined;
  }

  function render(): void {
    const answer = latest;
    const items = answer ? sortFavourites(answer.items) : [];
    setText(count, answer ? countWords(answer.items.length, answer.most) : "");
    const said = answer?.problem ? PROBLEM_WORDS[answer.problem] : "";
    setText(problem, said);
    problem.hidden = said === "";
    empty.hidden = !answer || items.length > 0;
    // The keyboard stays on the same button of the same row when the rows are drawn again.
    const focused = document.activeElement instanceof HTMLElement && list.contains(document.activeElement)
      ? { id: document.activeElement.closest<HTMLElement>("li")?.dataset.fav,
        part: document.activeElement.classList.contains("fav-unstar") ? ".fav-unstar"
          : document.activeElement.classList.contains("fav-trips") ? ".fav-trips" : ".fav-go" }
      : null;
    const now = Date.now() / 1000;
    list.replaceChildren(...items.map((fav) => {
      const li = el("li");
      li.dataset.fav = fav.id;
      li.dataset.state = fav.state;
      const go = el("button", "fav-go");
      go.type = "button";
      const action = rowAction(fav, now);
      go.disabled = action === null;
      const state = el("span", "fav-state", stateWords(fav, now, layerOn(fav)));
      if (fav.state === "away") setTip(go, AWAY_TIP);
      const kept = keptWords(fav);
      go.append(icon(fav.kind), el("span", "fav-name", favName(fav)), state);
      if (kept) go.append(el("span", "fav-kept", kept));
      const unstar = el("button", "fav-unstar");
      unstar.type = "button";
      const words = unstarWords(fav);
      unstar.setAttribute("aria-label", words);
      unstar.dataset.tip = words;
      unstar.dataset.tipSide = "left";
      unstar.append(icon("star"));
      // Its trips and track (part 2): nothing for a plane hidden at its owner's request.
      const trips = el("button", "fav-trips");
      trips.type = "button";
      trips.disabled = fav.state === "hidden";
      const tripsWords = tripsButtonWords(favName(fav));
      trips.setAttribute("aria-label", tripsWords);
      trips.dataset.tip = fav.state === "hidden" ? tripsWords : `${tripsWords}. ${TRIPS_BUTTON_TIP}`;
      trips.dataset.tipSide = "left";
      trips.append(icon("open"));
      li.append(go, trips, unstar);
      return li;
    }));
    if (focused?.id) {
      list.querySelector<HTMLElement>(`li[data-fav="${CSS.escape(focused.id)}"] ${focused.part}`)
        ?.focus({ preventScroll: true });
    }
    label();
  }

  async function ask(): Promise<void> {
    if (asking) return;
    asking = true;
    try {
      const answer = cleanFavourites(await api.getFavourites());
      if (answer) {
        latest = answer;
        askedRev = answer.rev;
        const open = tripsView?.openId();
        if (open) tripsView?.update(answer.items.find((one) => one.id === open));
      }
    } catch {
      // The engine did not answer: the rows stay as they were, and it is asked again in a moment.
    } finally {
      asking = false;
    }
    if (isOpen) render();
  }

  function setOpen(next: boolean, keyboard = false): void {
    if (next === isOpen) return;
    isOpen = next;
    opener.setAttribute("aria-expanded", String(next));
    panel.dataset.open = String(next);
    if (next) {
      const active = document.activeElement;
      back = active instanceof HTMLElement && active !== document.body ? active : null;
      byKeyboard = keyboard;
      slidePanel(panel, true, { side: "left", clip: true });
      bus.emit("favourites:panel", { open: true, via: keyboard ? "key" : "click" });
      render();
      void ask();
      timer = window.setInterval(() => void ask(), ASK_MS);
      if (keyboard) close.focus({ preventScroll: true });
    } else {
      window.clearInterval(timer);
      const inside = panel.contains(document.activeElement);
      tripsView?.close();
      slidePanel(panel, false, { side: "left", clip: true });
      bus.emit("favourites:panel", { open: false });
      if (inside && (byKeyboard || (document.activeElement as HTMLElement | null)?.matches(":focus-visible"))) {
        (back?.isConnected ? back : opener).focus({ preventScroll: true });
      } else if (inside) {
        (document.activeElement as HTMLElement | null)?.blur();
      }
      back = null;
      label();
    }
  }

  toggleImpl = (via) => setOpen(!isOpen, via === "key");
  closeImpl = () => {
    if (!isOpen) return false;
    setOpen(false);
    return true;
  };

  // One favourite's trips and track, in the list's own place (part 2). Back from them, the keyboard goes to that
  // row's trips button (or, the row gone, to the list's close button).
  tripsView = initFavouriteTrips(panel, list, (id, keyboard) => {
    render();
    if (!keyboard) return;
    const again = list.querySelector<HTMLElement>(`li[data-fav="${CSS.escape(id)}"] .fav-trips`);
    (again ?? close).focus({ preventScroll: true });
  });

  setTip(opener, BUTTON_TIP);
  opener.addEventListener("click", (event) => setOpen(!isOpen, event.detail === 0));
  close.addEventListener("click", () => setOpen(false));
  // The ship filter takes the same spot: it opening closes the list.
  bus.on("ship-filter:panel", ({ open }) => { if (open) setOpen(false); });
  // The stars changed: the button's count, and the list at once while it is open.
  watch("favourites", (message) => {
    label();
    if (isOpen && message.rev !== askedRev) void ask();
  });

  list.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const li = target?.closest<HTMLElement>("li[data-fav]");
    const fav = latest?.items.find((one) => one.id === li?.dataset.fav);
    if (!li || !fav) return;
    if (target?.closest(".fav-trips")) {
      tripsView?.open(fav, event.detail === 0);
      return;
    }
    if (target?.closest(".fav-unstar")) {
      // Pressed from the keyboard, the focus goes on to the next row's cross (the one before, at the end), or
      // to the list's close button when none is left: never lost to the page.
      const index = [...list.children].indexOf(li);
      const keyboard = event.detail === 0;
      api.removeFavourite(fav.id).then((answer) => {
        latest = cleanFavourites(answer) ?? latest;
        render();
        const active = document.activeElement;
        const lost = active === null || active === document.body || panel.contains(active);
        if (keyboard && isOpen && lost && !list.contains(active)) {
          const rows = list.children;
          const next = rows[Math.min(index, rows.length - 1)]?.querySelector<HTMLElement>(".fav-unstar") ?? null;
          (next ?? close).focus({ preventScroll: true });
        }
      }, (error) => {
        const words = error instanceof EngineSaid && error.sentence ? error.sentence : "Could not reach the engine.";
        setText(problem, words);
        problem.hidden = false;
      });
      return;
    }
    if (!target?.closest(".fav-go")) return;
    const action = rowAction(fav, Date.now() / 1000);
    if (action && "go" in action) bus.emit("search:go", action.go);
    else if (action) bus.emit("place:show", action.show);
  });

  // Clearing the recorded positions is in Settings, Data: opened there, at the favourites' row.
  // (The first time a page opens the Data tab, its list comes from the engine a moment later: Settings waits for it.)
  settings.addEventListener("click", (event) => {
    openSettingsAtPart("favourites", event.detail === 0);
  });
  label();
}
