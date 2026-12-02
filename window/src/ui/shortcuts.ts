// Keyboard shortcuts. The same keys are shown in the tooltips (data-keys in index.html).

import { dismissAlerts } from "./alerts";
import { closeCameraSources } from "./bottomstrip";
import { closeCamera, shrinkCamera } from "./camerapanel";
import { closeCredits } from "./creditspanel";
import { putPlaceAway, stopFollowing } from "./details";
import { toggleLayer } from "./layers";
import { chooseStyle, STYLE_IDS } from "./mapbar";
import { closeMarketChart } from "./marketchart";
import { newsEscape } from "./newstabs";
import { closeMarketCard } from "./ribbon";
import { closeSearch, openSearch } from "./search";

const ACTIONS: Record<string, () => void> = {
  s: () => toggleLayer("ships"),
  p: () => toggleLayer("planes"),
  c: () => toggleLayer("cameras"),
  w: () => toggleLayer("weather"),
  n: () => toggleLayer("news"),
  m: () => toggleLayer("markets"),
  "/": openSearch,
  // One step back at a time: the alert banner, while the keyboard is in it
  // (and nothing else); the search box, while the keyboard is in it; the
  // chart of a market figure; the credits panel; then a pinned market card
  // (none of these ever touches the tracking or the tabs); then the list of
  // camera sources; then, with the
  // News tab in front, the news item and then the news itself (never the
  // tracking); else a picture shown large, then the camera, then a ship's
  // destination shown on the map (the map goes back to the ship), then the tracking.
  escape: () => {
    const active = document.activeElement;
    if (active && document.getElementById("alerts")?.contains(active)) {
      dismissAlerts();
      return;
    }
    if (active && document.getElementById("search")?.contains(active) && closeSearch()) return;
    if (closeMarketChart() || closeCredits() || closeMarketCard()) return;
    if (!closeCameraSources() && !newsEscape() && !shrinkCamera() && !closeCamera() && !putPlaceAway()) stopFollowing();
  },
};
STYLE_IDS.forEach((id, index) => {
  ACTIONS[String(index + 1)] = () => chooseStyle(id);
});

function isTyping(target: EventTarget | null): boolean {
  return target instanceof HTMLElement
    && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));
}

export function initShortcuts(): void {
  window.addEventListener("keydown", (event) => {
    // Ctrl+F always opens the search box, even from a text field: the browser's own find never opens.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      openSearch();
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || isTyping(event.target)) return;
    const action = ACTIONS[event.key.toLowerCase()];
    if (!action) return;
    // "/" would otherwise be typed into the box it opens.
    if (event.key === "/") event.preventDefault();
    action();
  });
}
