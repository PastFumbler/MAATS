// The button "Look for news in this area" over the map (docs/ARCHITECTURE.md,
// "News for an area"). It shows while the News layer is on and the map is
// zoomed in to AREA_MIN_ZOOM or further, on the flat map and on the globe.
// Pressed, it asks the engine which of the news it holds names a place of
// the view (the countries, regions, larger towns, ports and seas of the place
// lists on this PC) or lies in it, and hands the answer on ("news:area"):
// the News tab lists it, the map shows its circles. Nothing is asked of
// anybody else, and nothing is asked before the button is pressed.
//
// While a search is on its way the button says so and stays where the
// keyboard is (aria-disabled, not disabled); its words are a live region, so
// a failure is said aloud. Ending the area's news ("Back to all news",
// closing the news side, the layer switched off) also ends a search on its
// way: its answer, if it still comes, is dropped.

import { api } from "../api";
import { bus } from "../bus";
import { areaBox, areaButtonShown, cleanArea } from "../newslogic";
import { byId, watch } from "./kit";
import { dockDo, onDock } from "./newstabs";

/** How long a word about a failed search stays on the button. */
const SAID_MS = 4000;
const WORDS = "Look for news in this area";

export function initAreaNews(): void {
  const button = byId<HTMLButtonElement>("area-news");
  const words = byId("area-news-words");
  let layerOn = false;
  let zoom = NaN;
  let busy = false;
  /** Goes up when a new search starts or the area's news ends: an answer still on its way is then dropped. */
  let turn = 0;
  let saidTimer = 0;

  const show = (): void => {
    button.hidden = !areaButtonShown(layerOn, zoom);
  };
  const say = (text: string, lasting = 0): void => {
    clearTimeout(saidTimer);
    // (Written only when it changes: the words are a live region, said aloud at every change.)
    if (words.textContent !== text) words.textContent = text;
    if (lasting) saidTimer = window.setTimeout(() => { words.textContent = WORDS; }, lasting);
  };
  /** Drops a search on its way and puts the button back as it was. */
  const settle = (): void => {
    turn++;
    busy = false;
    button.removeAttribute("aria-disabled");
    button.removeAttribute("aria-busy");
    say(WORDS);
  };

  watch("state", (state) => {
    const on = state.layers.news === true;
    if (on === layerOn) return;
    layerOn = on;
    if (!on) {
      // The layer went off: whatever was found goes with it, and a search on its way.
      settle();
      if (bus.latest("news:area")) bus.emit("news:area", null);
    }
    show();
  });
  watch("view", (view) => {
    zoom = view.zoom;
    show();
  });
  // The area's news ended ("Back to all news", or one of the ways below): a search on its way ends too.
  bus.on("news:area", (area) => {
    if (area === null) settle();
  });
  // The news side was closed: the area's results go away with it, and a search on its way.
  onDock((now, before) => {
    if (!before.newsOpen || now.newsOpen) return;
    settle();
    if (bus.latest("news:area")) bus.emit("news:area", null);
  });

  button.addEventListener("click", async () => {
    const view = bus.latest("view");
    if (busy || !layerOn || !view) return;
    const box = areaBox(view.bbox, view.center);
    if (!box) return;
    busy = true;
    // (Not `disabled`: that would take the keyboard off the button.)
    button.setAttribute("aria-disabled", "true");
    button.setAttribute("aria-busy", "true");
    say("Looking for news in this area");
    const mine = ++turn;
    let found = null;
    try {
      found = cleanArea(await api.findAreaNews(box));
    } catch (error) {
      console.warn("could not look for the news of this area", error);
    }
    if (mine !== turn) return;
    busy = false;
    button.removeAttribute("aria-disabled");
    button.removeAttribute("aria-busy");
    if (!found) {
      say("The engine did not answer. Try again", SAID_MS);
      return;
    }
    say(WORDS);
    // An item open goes back to the list, which now shows the area's items.
    if (bus.latest("news:select")) bus.emit("news:select", null);
    bus.emit("news:area", found);
    dockDo({ type: "tab", tab: "news" });
  });
}
