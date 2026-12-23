// The button "Center" on the tracking strip (docs/ARCHITECTURE.md, "Tracking
// and looking around"; the strip is ui/tracking.ts). It shows while the camera
// has let go of what is tracked (the map side says so with "fleet:camera"); a
// click, T or Esc takes the map back to it and follows it again
// ("fleet:center"). Its tip says "Center on <name>", its label the whole name.
// When the ship's destination is on show, it puts the place away instead
// ("place:show" null) and the map side flies back from there: one way back for both.

import { bus } from "../bus";
import type { Events } from "../bus";
import { centerLabel, centerWords } from "../followlogic";
import { byId, watch } from "./kit";
import { setTip } from "./tooltip";

let press: (fromButton: boolean) => boolean = () => false;

/** T, or Esc in its turn (ui/shortcuts.ts): does what the button does, if it shows. True if it did. */
export function centerAgain(): boolean {
  return press(false);
}

export function initCenterButton(): void {
  const button = byId<HTMLButtonElement>("map-center");
  const words = byId("map-center-words");
  let offer: Events["fleet:camera"] = null;
  words.textContent = "Center";

  watch("fleet:camera", (next) => {
    offer = next;
    if (next) {
      button.setAttribute("aria-label", centerLabel(next.id, next.name));
      setTip(button, centerWords(next.id, next.name));
    }
    button.hidden = next === null;
  });

  press = (fromButton) => {
    if (offer === null || button.hidden) return false;
    const { id } = offer;
    const keyboardOnButton = fromButton && button.matches(":focus-visible");
    const destination = bus.latest("place:show")?.from?.id === id;
    // The button goes at once; the map side says what is true again within a frame or two.
    button.hidden = true;
    if (destination) bus.emit("place:show", null);
    else bus.emit("fleet:center", { id });
    requestAnimationFrame(() => requestAnimationFrame(() => { button.hidden = bus.latest("fleet:camera") == null; }));
    // The button has gone from under the keyboard: to the destination it came from, else to the map.
    if (keyboardOnButton) {
      const back = destination ? document.getElementById("details-dest") : null;
      (back ?? document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas"))?.focus({ preventScroll: true });
    }
    return true;
  };
  button.addEventListener("click", () => press(true));
}
