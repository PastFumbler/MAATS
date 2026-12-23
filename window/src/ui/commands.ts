// The commands more than one place of the interface offers (docs/ARCHITECTURE.md, "The new look, stage R1"): the
// star in the find list, and every entry of the right-click menu (ui/contextmenu.ts; the entries are chosen by
// menulogic.ts). Each does exactly what the button it copies does (the details panel's star, the tracking strip's
// Center and Stop, the card's cross, the place bar's buttons, the Settings switch, the map's North up), and says a
// refusal with a note over the map.

import { api, EngineSaid } from "../api";
import { bus } from "../bus";
import type { Events } from "../bus";
import type { MenuCommand, MenuTarget } from "../menulogic";
import { copyWords } from "../picklogic";
import { centerAgain } from "./centerbutton";
import { showDestination, stopFollowing } from "./details";
import { newsHere, weatherHereAt } from "./placebar";
import { toggleCountries } from "./settings";
import { note } from "./slots";
import { closeTopCard } from "./tracking";

/** Stars a ship or plane, or unstars it when it is starred. A refusal is said in the Notes slot. */
export async function toggleFavourite(id: string): Promise<void> {
  const starred = bus.latest("favourites")?.starred.includes(id) ?? false;
  try {
    await (starred ? api.removeFavourite(id) : api.addFavourite(id));
  } catch (error) {
    const words = error instanceof EngineSaid && error.sentence ? error.sentence : "Could not reach the engine.";
    note(words, { id: `favourite:${id}` });
  }
}

/**
 * What a menu was opened on: the map side's pick ("menu:open"; `token` names it for "Open its card"), or the place
 * bar's More (no token: it has no thing to open).
 */
export interface MenuContext {
  what: MenuTarget;
  at: { lat: number; lon: number } | null;
  country: NonNullable<Events["menu:open"]>["country"];
  lists: boolean;
  token: number | null;
}

/**
 * Puts words on the clipboard and says what went there ("Position copied", "Name copied"; DESIGN.md 12.5), or
 * that it could not ("Could not copy.").
 */
async function copy(words: string, what: "Position" | "Name"): Promise<void> {
  try {
    await navigator.clipboard.writeText(words);
    note(`${what} copied`, { id: "copied" });
  } catch {
    note("Could not copy.", { id: "copied" });
  }
}

/** The tracked thing's own card in front again: the cards over it close, the Details tab comes to the front. */
function showOwnCard(): void {
  const panel = document.getElementById("details");
  if (document.getElementById("tab-details")?.getAttribute("aria-selected") === "false") {
    document.getElementById("tab-details")?.click();
  }
  // (Each close shows the card under it; a few at most lie over the tracked thing's.)
  for (let tries = 0; tries < 8 && panel && panel.dataset.form !== "object"; tries++) {
    if (!closeTopCard()) break;
  }
}

/** Runs a menu entry (ui/contextmenu.ts) for what the menu was opened on. */
export function runCommand(command: MenuCommand, on: MenuContext): void {
  const { what, at } = on;
  const fleetId = what.kind === "fleet" ? what.id : null;
  switch (command) {
    case "track":
      if (fleetId !== null) bus.emit("fleet:select", { id: fleetId });
      return;
    case "stopTracking":
      stopFollowing();
      return;
    case "center":
      centerAgain();
      return;
    case "showCard":
      showOwnCard();
      return;
    case "toggleFavourite":
      if (fleetId !== null) void toggleFavourite(fleetId);
      return;
    case "showDestination":
      showDestination();
      return;
    case "copyName":
      if (what.kind === "fleet") void copy(what.name, "Name");
      return;
    case "copyPosition":
      if (at) void copy(copyWords(at.lat, at.lon), "Position");
      return;
    case "open":
      if (on.token !== null) bus.emit("menu:run", { token: on.token, command: "open" });
      return;
    case "countryCard":
      if (on.country) bus.emit("country:select", { key: on.country.key, cc: on.country.cc, name: on.country.name });
      return;
    case "weatherHere":
      if (!at) return;
      // The place bar for that point, with the weather as its second line (DESIGN.md 7.2); a found place's bar stays.
      if (!(what.kind === "ground" && on.token === null)) {
        bus.emit("place:picked", { lat: at.lat, lon: at.lon, country: on.country, lists: on.lists });
      }
      void weatherHereAt(at.lat, at.lon);
      return;
    case "newsHere":
      newsHere();
      return;
    case "outlines":
      toggleCountries();
      return;
    case "northUp":
      document.getElementById("north-up")?.click();
      return;
    case "removePlace":
      if (bus.latest("place:show")) bus.emit("place:show", null);
      return;
  }
}
