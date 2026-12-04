// The right toolbar's Maps button (docs/ARCHITECTURE.md, "The Maps button"):
// directly under the map styles, it opens the Settings panel on the Data tab
// at the Map library, with the keyboard focus on the library's heading. The L
// key and the "No map installed" note do the same. A dot on its icon while
// the engine downloads a map; its tooltip then says how far it has got.
//
// The page hears of a download from the Map library (bus "maps:job", which it
// sends whenever it asks), and asks the engine itself: once when the page
// starts (a download may have been running before a reload), when the link to
// the engine comes back, and every 2 seconds while a download runs and the
// library is not asking (Settings closed, or another tab in front). It asks
// nobody but the engine.

import { api } from "../api";
import { bus } from "../bus";
import { cleanMapJobAnswer, mapsTipWords } from "../maplibrarylogic";
import type { MapJob } from "../protocol";
import { byId } from "./kit";
import { openMapLibrary } from "./settings";
import { retip, setTip } from "./tooltip";

/** How often the button asks while a download runs and the library has not asked for that long. */
export const MAPS_ASK_MS = 2000;

export function initMapsButton(): void {
  const button = byId<HTMLButtonElement>("maps-open");
  const dot = byId("maps-busy");
  const noMapOpen = byId<HTMLButtonElement>("no-map-open");
  /** When the page last heard of the download (performance.now()), from anyone. */
  let heardAt = 0;
  let timer = 0;
  let asking = false;
  let linkUp = bus.latest("net:link")?.up === true;

  // detail 0: Enter or Space, not the mouse.
  for (const opener of [button, noMapOpen]) {
    opener.addEventListener("click", (event) => openMapLibrary(event.detail === 0));
  }

  function show(job: MapJob | null): void {
    const running = job?.state === "running";
    dot.hidden = !running;
    if (button.dataset.busy !== String(running)) button.dataset.busy = String(running);
    const words = mapsTipWords(job);
    if (button.dataset.tip !== words) {
      setTip(button, words);
      retip(button);
    }
  }

  /** While a download runs: asks MAPS_ASK_MS after the last news of it, unless news comes first. */
  function askLater(): void {
    clearTimeout(timer);
    timer = 0;
    if (bus.latest("maps:job")?.state !== "running") return;
    timer = window.setTimeout(() => void ask(), Math.max(0, heardAt + MAPS_ASK_MS - performance.now()));
  }

  async function ask(): Promise<void> {
    if (asking) return;
    asking = true;
    try {
      bus.emit("maps:job", cleanMapJobAnswer(await api.getMapJob()));
    } catch {
      // The engine could not say: asked again in a while, if a download was running.
      heardAt = performance.now();
      askLater();
    } finally {
      asking = false;
    }
  }

  bus.on("maps:job", (job) => {
    heardAt = performance.now();
    show(job);
    askLater();
  });
  bus.on("net:link", ({ up }) => {
    // Back after a break (the engine may have restarted): what is running now.
    if (up && !linkUp) void ask();
    linkUp = up;
  });
  show(null);
  void ask();
}
