// Keyboard shortcuts. The same keys are shown in the tooltips (data-keys in index.html).

import { closeCameraSources } from "./bottomstrip";
import { closeCamera, shrinkCamera } from "./camerapanel";
import { closeCredits } from "./creditspanel";
import { stopFollowing } from "./details";
import { toggleLayer } from "./layers";
import { chooseStyle, STYLE_IDS } from "./mapbar";
import { newsEscape } from "./newstabs";
import { closeMarketCard } from "./ribbon";

const ACTIONS: Record<string, () => void> = {
  s: () => toggleLayer("ships"),
  p: () => toggleLayer("planes"),
  c: () => toggleLayer("cameras"),
  w: () => toggleLayer("weather"),
  n: () => toggleLayer("news"),
  m: () => toggleLayer("markets"),
  // One step back at a time: the credits panel; then a pinned market card
  // (neither ever touches the tracking or the tabs); then the list of camera
  // sources; then, with the News tab in front, the news item and then the news
  // itself (never the tracking); else a picture shown large, then the camera,
  // then the tracking.
  escape: () => {
    if (closeCredits() || closeMarketCard()) return;
    if (!closeCameraSources() && !newsEscape() && !shrinkCamera() && !closeCamera()) stopFollowing();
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
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || isTyping(event.target)) return;
    ACTIONS[event.key.toLowerCase()]?.();
  });
}
