// The docked panel's two tabs, "Details" and "News", and when the panel is
// open at all. The rules are worked out in newslogic.ts (dockStep); this file
// feeds them what happens and puts the outcome on the page.
//
// The tabs exist only while the News layer is on. With it off the panel is
// exactly what it was before there was any news: open while a ship or plane
// is tracked or a camera is on show.
//
// Nothing here ever tracks, follows or lets go of anything: the tabs only
// decide which side of the panel is in front.

import { FLASH_MS } from "../alertlogic";
import { bus } from "../bus";
import { DOCK_AT_START, dockEscape, dockStep, dockView } from "../newslogic";
import type { Dock, DockEvent } from "../newslogic";
import { count } from "./format";
import { byId, watch } from "./kit";
import { slidePanel, sliding } from "./slide";

let dock: Dock = DOCK_AT_START;
const listeners: ((now: Dock, before: Dock) => void)[] = [];
let render: () => void = () => { /* the page is not ready yet: initNewsTabs draws what has gathered */ };

/** How the panel stands right now. */
export function dockNow(): Dock {
  return dock;
}

/** True while the News tab is the side of the panel in front. */
export function newsInFront(): boolean {
  return dockView(dock).tab === "news";
}

/** Calls `listener` whenever the panel changed, with how it stood before. */
export function onDock(listener: (now: Dock, before: Dock) => void): void {
  listeners.push(listener);
}

function commit(next: Dock): void {
  const before = dock;
  if (next === before) return;
  dock = next;
  render();
  for (const listener of [...listeners]) listener(dock, before);
  // The item view closed with its side of the panel: the circle on the map loses its rim too.
  if (dock.item === null && bus.latest("news:select")) bus.emit("news:select", null);
}

/** Something happened that the panel's tabs may care about. */
export function dockDo(event: DockEvent): void {
  commit(dockStep(dock, event));
}

/** details.ts says whether it has anything to show: a tracked ship or plane, or a camera. */
export function setDetailsShown(has: boolean): void {
  dockDo({ type: "details", has });
}

/** What waits for the panel to have slid away (whenDockGone). */
let afterGone: (() => void)[] = [];
function runAfterGone(): void {
  const waiting = afterGone;
  afterGone = [];
  for (const then of waiting) then();
}

/**
 * Runs `then` once the panel has slid away, or now if it is not sliding away: a change to what it shows that
 * would otherwise be seen on the panel as it leaves (ui/details.ts, its form).
 */
export function whenDockGone(then: () => void): void {
  if (document.getElementById("details")?.dataset.slide === "out") afterGone.push(then);
  else then();
}

/**
 * Esc, as far as the news is concerned: from an item back to the list, from
 * the list the news side closes. False when Esc is not the news's to handle.
 */
export function newsEscape(): boolean {
  const next = dockEscape(dock);
  if (!next) return false;
  commit(next);
  return true;
}

export function initNewsTabs(): void {
  const panel = byId("details");
  const tabs = byId("dock-tabs");
  const tabDetails = byId<HTMLButtonElement>("tab-details");
  const tabNews = byId<HTMLButtonElement>("tab-news");
  const tabCount = byId("tab-news-count");
  const handle = byId<HTMLButtonElement>("dock-handle");
  const handleCount = byId("dock-handle-count");
  const empty = byId("details-empty");

  /** The panel's contents as the dock has them: which tab is in front, and whether there are details. */
  function showInside(): void {
    const view = dockView(dock);
    panel.dataset.tab = view.tab;
    panel.dataset.has = String(dock.hasDetails);
    empty.hidden = !view.emptyShown;
    for (const [tab, name] of [[tabDetails, "details"], [tabNews, "news"]] as const) {
      const front = view.tab === name;
      tab.setAttribute("aria-selected", String(front));
      // One stop for the Tab key; the arrow keys move between the two.
      tab.tabIndex = front ? 0 : -1;
    }
  }

  render = () => {
    const view = dockView(dock);
    // Closing, it slides away as it was (the news list, or the ship's card), not as an empty Details tab: what
    // it holds changes once it has gone (or at once, if it was not on show).
    const going = view.panelHidden && (!panel.hidden || sliding(panel));
    if (!going) {
      runAfterGone();
      showInside();
    }
    // It slides out from under the right toolbar, and back under it (ui/slide.ts): as far as the toolbar is
    // wide, so that no part of it ever stands outside the window; no overshoot, which would open a gap there.
    slidePanel(panel, !view.panelHidden, {
      side: "right", rem: 6, flat: true, clip: true,
      closed: () => {
        runAfterGone();
        if (dockView(dock).panelHidden) showInside();
      },
    });
    tabs.hidden = !view.tabsShown;
    handle.hidden = !view.handleShown;
  };

  function showCount(): void {
    const total = dock.layerOn ? bus.latest("news")?.total ?? 0 : 0;
    const text = total > 0 ? count(total) : "";
    if (tabCount.textContent !== text) tabCount.textContent = text;
    if (handleCount.textContent !== text) handleCount.textContent = text;
  }

  // Alerts not yet seen in the News tab (ui/alerts.ts counts them): a badge on
  // the tab and on the handle, in the colour of the gravest, until the News
  // tab is in front. The label flashes with the banner when one more comes.
  const tabAlert = byId("tab-news-alert");
  const handleAlert = byId("dock-handle-alert");
  let unseenBefore = 0;
  let flashTimer = 0;
  bus.on("news:alerts", ({ unseen, severity, sinking }) => {
    const text = unseen > 0 ? count(unseen) : "";
    for (const [holder, badge] of [[tabNews, tabAlert], [handle, handleAlert]] as const) {
      holder.dataset.alert = String(unseen > 0);
      holder.dataset.alertSeverity = String(severity);
      holder.dataset.alertSinking = String(sinking);
      if (badge.textContent !== text) badge.textContent = text;
      badge.hidden = unseen === 0;
      badge.setAttribute("aria-label", unseen === 1 ? "1 new alert" : `${text} new alerts`);
    }
    const flash = unseen > unseenBefore && bus.latest("state")?.settings.news_alerts !== false;
    unseenBefore = unseen;
    if (flash) {
      clearTimeout(flashTimer);
      tabNews.dataset.flash = handle.dataset.flash = "false";
      void tabNews.offsetWidth;
      tabNews.dataset.flash = handle.dataset.flash = "true";
      flashTimer = window.setTimeout(() => { tabNews.dataset.flash = handle.dataset.flash = "false"; }, FLASH_MS);
    } else if (unseen === 0) {
      clearTimeout(flashTimer);
      tabNews.dataset.flash = handle.dataset.flash = "false";
    }
  });

  tabDetails.addEventListener("click", () => dockDo({ type: "tab", tab: "details" }));
  tabNews.addEventListener("click", () => dockDo({ type: "tab", tab: "news" }));
  handle.addEventListener("click", () => {
    dockDo({ type: "tab", tab: "news" });
    tabNews.focus({ preventScroll: true });
  });
  tabs.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const to = newsInFront() ? "details" : "news";
    dockDo({ type: "tab", tab: to });
    (to === "news" ? tabNews : tabDetails).focus({ preventScroll: true });
  });

  watch("state", (state) => {
    dockDo({ type: "layer", on: state.layers.news === true });
    showCount();
  });
  // A click on a ship, a plane or a camera always brings up its details.
  bus.on("fleet:select", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  bus.on("camera:select", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  // So does a click on a race marker.
  bus.on("race:select", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  // And a natural hazard chosen on the map or on the alert banner.
  bus.on("hazard:select", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  // And the Outbreaks list (ui/outbreakpanel.ts).
  bus.on("outbreaks:open", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  // And a country chosen on the map (its card, ui/countrypanel.ts).
  bus.on("country:select", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  // And a fire hot spot or a volcanic ash warning chosen on the map (ui/spacepanel.ts).
  bus.on("space:select", (selection) => { if (selection) dockDo({ type: "chosen" }); });
  // A news item was chosen, on the map or in the list: the News tab shows it.
  bus.on("news:select", (selection) => dockDo({ type: "item", id: selection?.id ?? null }));
  watch("news", showCount);

  render();
  showCount();
}
