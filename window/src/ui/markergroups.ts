// The ring menu of a group of hazards and news (docs/ARCHITECTURE.md,
// "Hazards and news close together: groups"). Where hazard symbols, news
// circles and sinking markers lie too close on the map to be pointed at one
// by one, the map side draws one group marker and says so here
// ("marker:group"): the ring of the cameras' groups opens round it
// (ui/ringmenu.ts, the same look and the same ways to open and close it), one
// button per marker with its sign in the colour of its severity and its
// title beside it. Picking one does exactly what a click on that marker alone
// does: a hazard's card ("hazard:select"), a news item with the others of its
// circle ("news:select").
//
// Every title came from a feed: it is put on the page as plain text only.

import { bus } from "../bus";
import { hazardSignSvg } from "../hazardglyphs";
import { markerGroupWords, markerMoreWords, markerWords } from "../markergrouplogic";
import type { MarkerEntry, MarkerGroupView } from "../markergrouplogic";
import { pinSignSvg } from "../newsglyphs";
import type { HazardKind, NewsSymbol } from "../protocol";
import { watch } from "./kit";
import { createRingMenu } from "./ringmenu";

let shut: (fromEscape: boolean) => boolean = () => false;

/** Esc: closes the ring menu if it is open (the keyboard goes back to the group's stop). True if it was. */
export function closeMarkerRing(): boolean {
  return shut(true);
}

export function initMarkerGroups(): void {
  /** Whether a button's marker holds what is open in the panel. */
  const isChosen = (entry: MarkerEntry): boolean => {
    if (entry.kind === "hazard") return bus.latest("hazard:select")?.id === entry.id;
    const open = bus.latest("news:select")?.id;
    return open !== undefined && (open === entry.id || entry.mates.includes(open));
  };

  const menu = createRingMenu<MarkerGroupView, MarkerEntry>({
    ids: { keys: "marker-group-keys", ring: "marker-ring", line: "marker-ring-line", more: "marker-ring-more", moreList: "marker-ring-more-list" },
    stopClass: "marker-group-key",
    dataKey: "marker",
    entries: (group) => group.items,
    idOf: (entry) => entry.key,
    labelOf: (entry) => ({ name: entry.title, kind: entry.what }),
    fallback: (what) => what,
    words: markerWords,
    // Its sign, as on the map: the diamond of a hazard or the disc of a news circle in the colour of its
    // severity (styles.css, through data-severity), or the sinking marker's own.
    dress: (disc, item, entry) => {
      disc.dataset.severity = String(entry.severity);
      // A disease outbreak's plate is in the colour of its agency's level (styles.css, through data-level).
      if (entry.tone !== undefined) disc.dataset.level = String(entry.tone);
      disc.dataset.kind = entry.kind;
      item.dataset.kind = entry.kind;
      disc.append(entry.kind === "hazard" ? hazardSignSvg(entry.symbol as HazardKind) : pinSignSvg(entry.symbol as NewsSymbol));
    },
    countOf: (entry) => entry.count,
    groupWords: (group) => markerGroupWords(group.count, group.items.map((entry) => entry.kind)),
    chosenWords: ", the item open among them",
    // The items of the markers in the list (a news circle may hold several), as the group's own words count them.
    moreWords: (rest) => markerMoreWords(rest.reduce((sum, entry) => sum + entry.count, 0), rest.map((entry) => entry.kind)),
    isChosen,
    pick: (entry) => {
      if (entry.kind === "hazard") bus.emit("hazard:select", { id: entry.id, from: "map" });
      // The others of the circle go along: the panel lists them under "Also at this spot".
      else bus.emit("news:select", { id: entry.id, from: "map", mates: entry.mates });
    },
    closed: () => bus.emit("marker:group", null),
    openFromKey: (group) => bus.emit("marker:group", { ...group, via: "key" }),
  });
  shut = menu.shut;

  // What the map side says.
  watch("marker:group", (next) => {
    if (next) menu.show(next);
    else menu.hide();
  });
  watch("marker:groups", ({ groups }) => menu.setGroups(groups));
  // What is open in the panel changed: the ring marks it.
  bus.on("hazard:select", () => menu.redraw());
  bus.on("news:select", () => menu.redraw());
}
