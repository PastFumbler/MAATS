// Keyboard shortcuts. The same keys are shown in the tooltips (data-keys in index.html).

import { bus } from "../bus";
import { STYLE_KEYS } from "../maplibrarylogic";
import { moonEscape } from "../moon";
import { dismissAlerts } from "./alerts";
import { closeCameraSources } from "./bottomstrip";
import { closeCamera, shrinkCamera } from "./camerapanel";
import { closeCameraRing } from "./camgroups";
import { closeContextMenu } from "./contextmenu";
import { centerAgain } from "./centerbutton";
import { closeCredits } from "./creditspanel";
import { pressStar, stopFollowing } from "./details";
import { closeFavourites, toggleFavourites } from "./favourites";
import { closeFeeds } from "./feeds";
import { foldAdvisories, toggleAdvisories } from "./advisorypanel";
import { closeShipFilter, toggleShipFilter } from "./filters";
import { closeStartCard, toggleLayer } from "./layers";
import { chooseStyle, STYLE_IDS, toggleDayNight, toggleGlobe } from "./mapbar";
import { closeHazard } from "./hazardpanel";
import { closeOutbreaks } from "./outbreakpanel";
import { closePlaceBar } from "./placebar";
import { closeInfra } from "./infrapanel";
import { closeMarketChart } from "./marketchart";
import { closeMarkerRing } from "./markergroups";
import { newsEscape } from "./newstabs";
import { closeRace } from "./racepanel";
import { closeMarketCard } from "./ribbon";
import { closeSearch, openSearch } from "./search";
import {
  closeSettings, openMapLibrary, openSettings, settingsEscape, settingsOpen, toggleCountries, togglePlates, toggleSettings,
} from "./settings";
import { tourEscape } from "./tour";
import { updateEscape } from "./update";
import { closeWhatsNew } from "./whatsnew";
import { toggleWxMap } from "./wxcard";
import { foldSpace, toggleSpaceCard } from "./spacecard";
import { closeSpacePanel } from "./spacepanel";

const ACTIONS: Record<string, () => void> = {
  s: () => toggleLayer("ships"),
  p: () => toggleLayer("planes"),
  c: () => toggleLayer("cameras"),
  w: () => toggleLayer("weather"),
  n: () => toggleLayer("news"),
  m: () => toggleLayer("markets"),
  r: () => toggleLayer("races"),
  // Natural hazards (docs/ARCHITECTURE.md, "Natural hazards"). Z for haZards: H is the heat map.
  z: () => toggleLayer("hazards"),
  // The governments' travel advice: its panel, and the banner on a rise to "do not travel"
  // (docs/ARCHITECTURE.md, "Travel advice"). V for voyage: T is "Center on", A the airports.
  v: toggleAdvisories,
  // Ports and airports (docs/ARCHITECTURE.md, "Ports and airports on the map"). O for pOrts (P is Planes); A for airports.
  o: () => toggleLayer("ports"),
  a: () => toggleLayer("airports"),
  // The weather maps, one at a time (docs/ARCHITECTURE.md, "Weather maps"): H for heat, U for umbrella;
  // and the wind over either or alone, B for breeze.
  h: () => toggleWxMap("temperature"),
  u: () => toggleWxMap("rain"),
  b: () => toggleWxMap("wind"),
  // From satellites (docs/ARCHITECTURE.md, "From satellites"): its card opens, the keyboard on its first switch, or
  // folds. K: the keys of the four layers' own names are taken.
  k: toggleSpaceCard,
  // The earth as a ball, or the flat map again (docs/ARCHITECTURE.md, "Globe"). G for globe.
  g: toggleGlobe,
  // The night side shaded, with city lights (docs/ARCHITECTURE.md, "Day and night"). D for day.
  d: toggleDayNight,
  // Every country's outline, the one under the pointer lit up (docs/ARCHITECTURE.md, "Countries"). Y for countrY,
  // as Z is for haZards: C is the Cameras layer.
  y: toggleCountries,
  // The tectonic plates' boundaries and names (docs/ARCHITECTURE.md, "Tectonic plates (Map library)"). E for
  // the Earth's plates (P is Planes).
  e: togglePlates,
  "/": openSearch,
  // The ship filter panel, only while Ships is on (the panel says so itself).
  f: () => toggleShipFilter(),
  // Favourites (docs/ARCHITECTURE.md, "Favourites (part 1)"): * stars (or unstars) the ship or plane on show in
  // the details panel (any keyboard's *, the number pad's too; nothing while none is on show); J opens or closes the
  // Favourites list (J sits by F, the filter, on the home row).
  "*": () => void pressStar(),
  j: toggleFavourites,
  // The Settings panel (the keyboard goes to the tab in front).
  ",": () => toggleSettings(true),
  // The Map library: Settings, Data, the keyboard on the library (as the toolbar's Maps button). L for library.
  l: () => openMapLibrary(true),
  // "Center on <name>": back to what is tracked, and follow it again; nothing while the button is not shown.
  // (C is the Cameras layer.)
  t: () => void centerAgain(),
  // One step back at a time: the first-open tour, while it is open and not
  // waiting for Settings (Esc skips it; docs/ARCHITECTURE.md, "The first-open
  // tour"); the Settings panel, while it is open (it lies over everything
  // else: a key box with text in it that has the keyboard is emptied, else it
  // closes; Esc in its text boxes is handled by the panel itself); What's new, while it is open; the right-click
  // menu (on top of everything on the map); the ring menu of a camera group, or of a group of
  // hazards and news (its "+N more" list first; only one is ever open); the alert banner, while the keyboard is in it
  // (and nothing else); the start card and the update line, while the keyboard is in them; the find list,
  // while the keyboard is in the box; the bottom bar's pop-ups: the list of camera sources, then the Feeds
  // pop-up, the credits panel, the chart of a market figure and then its pinned card (none of these ever
  // touches the tracking or the tabs);
  // the Travel advice panel, while the keyboard is in it (it folds); the From satellites card (it folds); the
  // Moon's close-up (back to the view it was opened from); the ship filter panel; the Favourites list (which
  // stands in the same spot); then,
  // with the News tab in front, the news item and then the news itself (never
  // the tracking); else a picture shown large, then the camera, then the map's
  // "Center on <name>" button while it shows (the map goes back to what is
  // tracked, also from a ship's destination shown on the map), then the place
  // bar (the place clicked, or a place found: one Esc takes the bar and its
  // pin; a found place whose bar is hidden, as in the Moon's close-up, goes
  // too), then the tracking.
  // A country chosen on the map is let go just after the port and airport
  // card closes, before the map goes back to what is tracked.
  escape: () => {
    // The tour first: Esc skips it, and nothing else happens (while Settings is open the tour waits out of sight).
    if (tourEscape()) return;
    // Settings next: it lies over everything else, which is dimmed under it.
    if (settingsOpen()) {
      settingsEscape();
      return;
    }
    // What's new next: it lies over the middle of the map, and closing it is all Esc does.
    if (closeWhatsNew()) return;
    // The right-click menu next: it stands over everything on the map, a ring menu opened under it too.
    if (closeContextMenu()) return;
    // The ring menu of a camera group next: it is what the user is choosing in right now.
    if (closeCameraRing()) return;
    if (closeMarkerRing()) return;
    const active = document.activeElement;
    if (active && document.getElementById("alerts")?.contains(active)) {
      dismissAlerts();
      return;
    }
    // The start card and the update line, while the keyboard is in them (they share the Alert slot with the
    // banner): the card closes as its cross does; the line is put off with Later, or a note's cross closes it.
    if (active && document.getElementById("start-hint")?.contains(active) && closeStartCard()) return;
    if (active && document.getElementById("update-line")?.contains(active) && updateEscape()) return;
    if (active && document.getElementById("search")?.contains(active) && closeSearch()) return;
    // The bottom bar's pop-ups next (DESIGN.md 10.4, step 5): the list of camera sources opened from Feeds first,
    // then the Feeds pop-up, Credits and a pinned market figure (one of them at a time); a figure's chart, which
    // lies over its card, goes before the card.
    if (closeCameraSources()) return;
    if (closeFeeds()) return;
    if (closeCredits() || closeMarketChart() || closeMarketCard()) return;
    // The Travel advice panel, while the keyboard is in it: it folds (the layer stays on).
    if (active && document.getElementById("advisories")?.contains(active) && foldAdvisories()) return;
    // The From satellites card, while the keyboard is in it: it folds (its layers stay on).
    if (foldSpace()) return;
    // The Moon's close-up (docs/ARCHITECTURE.md, "Looking at the Moon"): Esc goes back to the view it was opened
    // from, before it closes a side panel or lets go of what the camera follows.
    if (moonEscape()) return;
    if (closeShipFilter() || closeFavourites()) return;
    // (The race form, the hazard form and the port and airport form close at the camera's step: they never share the panel.)
    if (!newsEscape() && !shrinkCamera() && !closeCamera() && !closeRace() && !closeHazard()
      && !closeOutbreaks() && !closeInfra() && !closeCountry() && !closeSpacePanel() && !centerAgain()
      && !closePlaceBar() && !putAwayFoundPlace()) {
      stopFollowing();
    }
  },
};

/**
 * A place found (the find box, Busiest places, World today, Favourites) on
 * show whose place bar is hidden (closePlaceBar() did nothing): Esc puts it
 * away, the map stays where it is. REVIEWED: nothing else could take its dot
 * and label off the map.
 */
function putAwayFoundPlace(): boolean {
  const shown = bus.latest("place:show");
  if (!shown || shown.from) return false;
  bus.emit("place:show", null);
  return true;
}
/** A country chosen on the map (docs/ARCHITECTURE.md, "Countries"): Esc lets it go, the map stays where it is. */
function closeCountry(): boolean {
  if (!bus.latest("country:select")) return false;
  bus.emit("country:select", null);
  return true;
}

// 1 Operations, 2 Satellite, 5 Terrain, 6 Seabed; 3 and 4 (the old Light and Neon) do nothing.
for (const id of STYLE_IDS) ACTIONS[STYLE_KEYS[id]] = () => chooseStyle(id);

/**
 * Keys that open a panel which would lie under the dim of the Settings panel: pressed while it is open, Settings
 * closes first (as F's ship filter and the panel's own buttons do), and the key then does what it always does.
 * Every other key works as before while it is open (the layers, the looks, Y, E, G, D, T, *: the map changes
 * under it); "," and L act on Settings itself.
 */
const HAND_OVER = new Set(["j", "k", "v", "/"]);

/** Input types that take no typing: a shortcut pressed on one of them is still a shortcut. */
const NOT_TYPED = ["checkbox", "radio", "button", "submit", "reset"];

function isTyping(target: EventTarget | null): boolean {
  if (target instanceof HTMLInputElement) return !NOT_TYPED.includes(target.type);
  return target instanceof HTMLElement
    && (target.isContentEditable || ["TEXTAREA", "SELECT"].includes(target.tagName));
}

export function initShortcuts(): void {
  window.addEventListener("keydown", (event) => {
    // Ctrl+F always opens the search box, even from a text field: the browser's own find never opens. With
    // Settings open it closes first; typed in one of its text boxes, nothing happens (a half-typed key is never lost).
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      if (settingsOpen()) {
        if (isTyping(event.target)) return;
        closeSettings();
      }
      openSearch();
      return;
    }
    // Ctrl+, opens or closes the Settings panel; typed inside a text box it only opens it,
    // so that a half-typed key is never lost by it.
    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key === ",") {
      event.preventDefault();
      if (event.repeat) return;
      if (isTyping(event.target)) openSettings(undefined, true);
      else toggleSettings(true);
      return;
    }
    if (event.ctrlKey || event.altKey || event.metaKey || event.repeat || isTyping(event.target)) return;
    const action = ACTIONS[event.key.toLowerCase()];
    if (!action) return;
    // "/" would otherwise be typed into the box it opens.
    if (event.key === "/") event.preventDefault();
    if (HAND_OVER.has(event.key.toLowerCase()) && settingsOpen()) closeSettings();
    action();
  });
}
