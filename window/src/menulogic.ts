// The right-click menu's rules (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 7): which entries a
// right-click on the map, a ship, a plane or anything else drawn on it offers, in which order, with which words.
// Pure: src/menupick.ts picks what is under the pointer (exactly as a left click does, fleet.ts pickAt), and
// ui/contextmenu.ts shows the menu and runs what is chosen (ui/commands.ts).
//
// The rules (DESIGN.md 7.1 to 7.3, as stage R1 builds them):
// - A title that names the thing ("Ship: SILVER HARMONY", "Camera: Harbour mouth", "News story: HEADLINE...",
//   "France, 48.86 N 2.35 E"; the kind alone while its name is not known yet), then at most nine
//   entries, the place's entries last after a thin line: Weather here, Copy the position.
// - A switch says its state in words ("Country outlines: off"). No keys are printed.
// - An entry that cannot run now says why in its own words ("News here: zoom in first"), never greyed alone.
// - A group marker and the Moon have no menu in stage R1 (DESIGN.md's "Open the group" and "Look at the Moon
//   closely" come later; KNOWN-ISSUES.md).

import { pickedName, positionWords } from "./picklogic";
import type { PickedCountry } from "./picklogic";

/**
 * What a right-click picked, as data (it goes on the bus: "menu:open"): a ship or plane, anything else drawn on the
 * map (a camera, a news circle, a hazard, a race, a port or airport, a fire, World today's marker: `layerId` is the
 * drawn layer, `sort` the object's own kind where it says one, "port" or "airport"), or bare map.
 */
export type MenuTarget =
  | { kind: "fleet"; id: string; name: string; plane: boolean }
  | { kind: "thing"; layerId: string; sort?: string; name?: string }
  | { kind: "ground" };

/** What fleet.ts pickAt() can find: a menu's target, or what opens none (the Moon in front, a group marker, nothing). */
export type PickTarget = MenuTarget | { kind: "moon" } | { kind: "group" } | { kind: "nothing" };

/** Every command an entry can run (ui/commands.ts, runCommand). */
export type MenuCommand =
  | "track" | "stopTracking" | "center" | "showCard" | "toggleFavourite" | "showDestination" | "copyName"
  | "open" | "countryCard" | "weatherHere" | "newsHere" | "copyPosition" | "outlines" | "northUp" | "removePlace";

/** One entry: its command, its words, and (when it cannot run now) why, which its words then say. */
export interface MenuEntry { command: MenuCommand; words: string; disabled?: string }
/** An entry, or the thin line before the place's entries. */
export type MenuRow = MenuEntry | "line";

/** The most entries a menu has (DESIGN.md 7.1 rule 4). */
export const MENU_MOST = 9;

/** Everything the rows depend on, read from the bus and the page by ui/contextmenu.ts. */
export interface MenuInput {
  what: MenuTarget;
  /** The point (for a ship or plane: where it is drawn); null: none (then no place entries). */
  at: { lat: number; lon: number } | null;
  /** The country at the point and whether the place lists are on this PC (picklogic.ts, pickedName). */
  country: PickedCountry | null;
  lists: boolean;
  /** A found place's name when the menu is the place bar's "More" for it (it then has Remove). */
  found?: string;
  /** What is tracked (its id), whether the camera follows it, and whether another card lies over its own. */
  tracked: string | null;
  following: boolean;
  cardOnTop: boolean;
  /** Whether the ship or plane is in Favourites; whether the tracked ship's card shows a destination to show. */
  starred: boolean;
  destination: boolean;
  /** The News layer on, and the map too far out for the area's news (newslogic.ts, areaButtonShown). */
  newsOn: boolean;
  newsFar: boolean;
  /** Country outlines on (Settings, Display); the map turned or tilted ("map:turned"). */
  outlinesOn: boolean;
  turned: boolean;
}

/** The word for a thing drawn on the map, by the layer it is drawn in (and the object's own kind, for a port or an airport). */
export function kindWord(layerId: string, sort?: string): string {
  if (layerId === "cameras" || layerId.startsWith("camera")) return "Camera";
  if (layerId === "news-sink-discs" || layerId === "news-sink-halo") return "Sinking ship";
  if (layerId.startsWith("news-")) return "News story";
  if (layerId.startsWith("hazard-")) return "Hazard";
  if (layerId.startsWith("races-")) return "Race";
  if (layerId === "infra-halo") return sort === "port" ? "Port" : sort === "airport" ? "Airport" : "Port or airport";
  if (layerId === "space-fires") return "Fire hot spot";
  if (layerId.startsWith("space-ash")) return "Ash warning";
  if (layerId === "world-marks") return "World today";
  return "On the map";
}

/** The most characters of a thing's name in the menu's title, the "..." included (a headline can be long). */
export const TITLE_NAME_MOST = 40;

/** A name cut to TITLE_NAME_MOST characters, at a space where one is near the end. */
function cutName(name: string): string {
  if (name.length <= TITLE_NAME_MOST) return name;
  const room = TITLE_NAME_MOST - 3;
  const space = name.lastIndexOf(" ", room);
  return `${(space >= room - 12 ? name.slice(0, space) : name.slice(0, room)).trimEnd()}...`;
}

/** Whether a drawn layer is a news circle (a story opens in the News list, not on a card). */
const isNews = (layerId: string): boolean => layerId.startsWith("news-");

/** The menu's title line. */
export function menuTitle(input: MenuInput): string {
  const { what } = input;
  if (what.kind === "fleet") return `${what.plane ? "Plane" : "Ship"}: ${what.name}`;
  if (what.kind === "thing") {
    const kind = kindWord(what.layerId, what.sort);
    return what.name ? `${kind}: ${cutName(what.name)}` : kind;
  }
  const name = input.found ?? pickedName(input.country, input.lists);
  if (!input.at) return name || "The map";
  const where = positionWords(input.at.lat, input.at.lon);
  return name ? `${name}, ${where}` : where;
}

const entry = (command: MenuCommand, words: string): MenuEntry => ({ command, words });
/** The entry when `on`, else none. */
const when = (on: boolean, command: MenuCommand, words: string): MenuEntry[] => (on ? [entry(command, words)] : []);

/** The place's entries: Weather here, and Copy the position (none without a point). */
function placeRows(input: MenuInput): MenuRow[] {
  if (!input.at) return [];
  return [entry("weatherHere", "Weather here"), entry("copyPosition", "Copy the position")];
}

const favouriteRow = (input: MenuInput): MenuEntry =>
  entry("toggleFavourite", input.starred ? "Remove from Favourites" : "Add to Favourites");

/** News here: only while News is on; greyed with its reason while the map is too far out (DESIGN.md 5.1). */
function newsRow(input: MenuInput): MenuEntry[] {
  if (!input.newsOn) return [];
  return [input.newsFar
    ? { command: "newsHere", words: "News here: zoom in first", disabled: "zoom in first" }
    : entry("newsHere", "News here")];
}

/** The entries, in order; [] for no menu at all. At most MENU_MOST entries (the line is not one). */
export function menuRows(input: MenuInput): MenuRow[] {
  const { what } = input;
  let rows: MenuRow[];
  if (what.kind === "fleet") {
    const mine = input.tracked === what.id;
    const own: MenuEntry[] = mine
      ? [
        ...when(!input.following, "center", "Center"),
        entry("stopTracking", "Stop tracking"),
        ...when(input.cardOnTop, "showCard", "Show its card"),
        favouriteRow(input),
        ...when(input.destination, "showDestination", "Show its destination"),
        entry("copyName", "Copy its name"),
      ]
      : [entry("track", "Track"), favouriteRow(input), entry("copyName", "Copy its name")];
    const place = placeRows(input);
    rows = place.length > 0 ? [...own, "line", ...place] : own;
  } else if (what.kind === "thing") {
    const place = placeRows(input);
    // A news circle's story opens in the News list (DESIGN.md 7.3, "Open the story"); anything else on its card.
    const open = entry("open", isNews(what.layerId) ? "Open the story" : "Open its card");
    rows = place.length > 0 ? [open, "line", ...place] : [open];
  } else {
    if (!input.at) return [];
    const here: MenuEntry[] = [
      ...when(input.country !== null && input.found === undefined, "countryCard", "Country card"),
      entry("weatherHere", "Weather here"),
      ...newsRow(input),
      entry("copyPosition", "Copy the position"),
      ...when(input.found !== undefined, "removePlace", "Remove"),
    ];
    const map: MenuEntry[] = [
      entry("outlines", input.outlinesOn ? "Country outlines: on" : "Country outlines: off"),
      ...when(input.turned, "northUp", "North up"),
    ];
    rows = [...here, "line", ...map];
  }
  // Never more than nine entries: the last ones go (the place's entries are on the place bar too).
  let entries = 0;
  const kept = rows.filter((row) => row === "line" || ++entries <= MENU_MOST);
  // (No line at either end.)
  while (kept[kept.length - 1] === "line") kept.pop();
  while (kept[0] === "line") kept.shift();
  return kept;
}
