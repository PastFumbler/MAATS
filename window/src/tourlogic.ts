// The plain rules of the first-open tour (docs/ARCHITECTURE.md, "The first-open
// tour"): its eight steps and their words, when it opens by itself, and where
// its card stands beside the control a step is about. Tested without a
// browser (tourlogic.test.ts); ui/tour.ts draws it.

import type { LinkId, State } from "./protocol";

export type StepId = "welcome" | "layers" | "search" | "tracking" | "maps" | "filters" | "settings" | "keys";
/** A side of the ring the card may stand on. */
export type Side = "right" | "left" | "below" | "above";
/**
 * How the card is placed: beside the ring (on the first of `sides` where it fits),
 * in the middle of the map (no ring), or inside the target at its top middle (the map itself).
 */
export type Placing = "beside" | "middle" | "inside-top";
/** The step's own buttons, under its words. */
export type Extra = "none" | "maps" | "keys";

export interface TourStep {
  id: StepId;
  title: string;
  /** Its lines, each a paragraph. */
  words: readonly string[];
  /** What the ring goes round: the union of those that can be seen. Empty: no ring. */
  targets: readonly string[];
  sides: readonly Side[];
  placing: Placing;
  extra: Extra;
}

/** Stands in a step's words for the keys of the map looks shown ("key 1", "keys 1 and 2", ...): see stepWords. */
export const LOOKS = "{looks}";

export const STEPS: readonly TourStep[] = [
  {
    id: "welcome", title: "Welcome to Planeteer - MAATS",
    words: [
      "A live map of ships and planes, with cameras, weather, news, markets, motor races, natural hazards, ports "
      + "and airports. "
      + "This short tour shows where things are.",
      "Skip it at any time with Esc; it is in Settings, About if you want it again.",
    ],
    targets: [], sides: [], placing: "middle", extra: "none",
  },
  {
    id: "layers", title: "What to show",
    words: [
      "Switch ships, planes, cameras, weather, news, markets, races, hazards, travel advice, ports and airports on or "
      + "off here, or with the keys S, P, C, W, N, M, R, Z, V, O and A.",
      "Nothing is fetched from the internet until you switch a layer on.",
    ],
    targets: ["#toolbar-left"], sides: ["right"], placing: "beside", extra: "none",
  },
  {
    id: "search", title: "Search",
    words: [
      "Find a ship or plane by name, call sign or number, a place such as a port or a city, or a position such "
      + "as 59.4, 24.7.",
      "Press / or Ctrl+F.",
      "Ships and planes are found while their layer is on. Places need the free place lists (Settings, Data).",
    ],
    // The box, while it is open, is taken into the ring too: the card stands off it and its help line.
    targets: ["#search", "#search-box"], sides: ["below", "right"], placing: "beside", extra: "none",
  },
  {
    id: "tracking", title: "Follow a ship or plane",
    words: [
      "Click a ship or plane to track it: the map follows it and its details open on the right.",
      "Drag the map to look around; a Center button then takes you back (or press T). Esc stops tracking.",
    ],
    targets: ["#map"], sides: [], placing: "inside-top", extra: "none",
  },
  {
    id: "maps", title: "Maps",
    words: [
      `Choose how the map looks here (${LOOKS}).`,
      "The Maps button opens the Map library, to download more maps (key L).",
      "Weather maps lay temperature or rain (forecast or radar) over the map, and moving wind (keys H, U and B). "
      + "Day and night shades where it is night now, with city lights (key D).",
    ],
    targets: ['#toolbar-right [aria-labelledby="style-label"]', "#maps-open", "#wxmaps-label",
      '#toolbar-right [aria-labelledby="wxmaps-label"]', "#no-map"],
    sides: ["left"], placing: "beside", extra: "maps",
  },
  {
    id: "filters", title: "Filters",
    words: [
      "Each Filter button chooses which ships or planes the map shows: by flag, type, airline, country, altitude "
      + "and more.",
      "Switch Ships or Planes on first. F opens the ship filter.",
    ],
    targets: ["#ship-filter-open", "#plane-filter-open"], sides: ["right"], placing: "beside", extra: "none",
  },
  {
    id: "settings", title: "Settings",
    words: [
      "The gear (or the , key) opens Settings: the map's look and units, news and camera sources, your own keys, "
      + "the maps and data on this PC, and About.",
    ],
    targets: ["#settings-open"], sides: ["left", "above"], placing: "beside", extra: "none",
  },
  {
    id: "keys", title: "Free keys for more",
    words: ["Planeteer - MAATS works without any key. Two free ones add more."],
    targets: ["#settings-open"], sides: ["left", "above"], placing: "beside", extra: "keys",
  },
];

/** The first line of the Maps step while no street map is installed. */
export const NO_MAP_WORDS = "No map is installed yet, so the map is blank. Download one in the Map library: it is used at "
  + "once, no restart.";
export const OPEN_LIBRARY_WORDS = "Open the Map library";
export const OPEN_KEYS_WORDS = "Open Your keys";
export const OPENED_WORDS = "Opened in your browser.";

/** One free key of the last step: what it adds, how to get it, and the button that opens its page. */
export interface KeyHelp {
  key: "openwaters" | "windy";
  name: string;
  adds: string;
  how: string;
  button: string;
  link: LinkId;
  tip: string;
}

export const KEY_HELP: readonly KeyHelp[] = [
  {
    key: "openwaters", name: "Open Waters token", adds: "adds more ships at once.",
    how: "No account needed: on the token page, copy the long token that starts with ak1., then paste it in "
      + "Settings, Your keys, and press Test and save.",
    button: "Get an Open Waters token", link: "openwaters-token-page",
    tip: "Opens openwaters.io/ais/token in your browser",
  },
  {
    key: "windy", name: "Windy webcams key", adds: "adds Windy's cameras.",
    how: "Make a free account at api.windy.com/keys, then paste the key in Settings, Your keys, and press Save.",
    button: "Get a Windy key", link: "windy-keys",
    tip: "Opens api.windy.com/keys in your browser",
  },
];

/** "Step 2 of 8". */
export function countWords(index: number): string {
  return `Step ${index + 1} of ${STEPS.length}`;
}

/** The forward button: "Next", and "Done" on the last step. */
export function nextWords(index: number): string {
  return index >= STEPS.length - 1 ? "Done" : "Next";
}

/**
 * The keys of the looks shown, in words: "key 1", "keys 1 and 2", "keys 1, 2, 5 and 6" (Operations is key 1,
 * Satellite 2, Terrain 5, Seabed 6). None: "key 1" (Operations is always in the toolbar).
 */
export function keysWords(keys: readonly string[]): string {
  const all = keys.length ? [...keys] : ["1"];
  if (all.length === 1) return `key ${all[0]}`;
  return `keys ${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`;
}

/**
 * A step's lines as shown: the Maps step says first that no map is installed,
 * when none is, and names the keys of the looks the toolbar shows (`keys`, in
 * order: "1" alone, "1" and "2" with Satellite, and so on).
 */
export function stepWords(step: TourStep, mapInstalled: boolean, keys: readonly string[] = ["1"]): string[] {
  const lines = step.words.map((line) => line.replace(LOOKS, keysWords(keys)));
  if (step.id === "maps" && !mapInstalled) return [NO_MAP_WORDS, ...lines];
  return lines;
}

/** A step number kept inside the tour. */
export function clampStep(index: number): number {
  if (!Number.isFinite(index)) return 0;
  return Math.min(STEPS.length - 1, Math.max(0, Math.trunc(index)));
}

/**
 * Whether the tour opens by itself on this state: the engine offers it
 * (`tour_auto`), it was never finished or skipped (`tour_seen` false, not
 * merely missing), and it has not opened by itself in this page's life yet.
 */
export function opensByItself(state: Pick<State, "settings" | "tour_auto"> | undefined, alreadyOpened: boolean): boolean {
  return !alreadyOpened && state?.tour_auto === true && state.settings?.tour_seen === false;
}

// ---------------------------------------------------------------- where the card stands

export interface Box { left: number; top: number; width: number; height: number }
export interface Size { width: number; height: number }

/** Kept this far inside the window. */
export const MARGIN = 12;
/** Between the ring and the card. */
export const GAP = 14;
/** The ring stands this far outside the target. */
export const RING_PAD = 4;
/** The card inside the map (the tracking step): this far under its top edge. */
export const INSIDE = 16;

const right = (box: Box): number => box.left + box.width;
const bottom = (box: Box): number => box.top + box.height;

/** The smallest box round all the given ones (null when there are none). */
export function unionBox(boxes: readonly Box[]): Box | null {
  const real = boxes.filter((box) => box.width > 0 && box.height > 0);
  if (real.length === 0) return null;
  const left = Math.min(...real.map((box) => box.left));
  const top = Math.min(...real.map((box) => box.top));
  return { left, top, width: Math.max(...real.map(right)) - left, height: Math.max(...real.map(bottom)) - top };
}

/** A box grown by `by` on every side, then cut to the window. */
export function ringBox(target: Box, view: Size, by = RING_PAD): Box {
  const left = Math.max(0, target.left - by);
  const top = Math.max(0, target.top - by);
  const r = Math.min(view.width, right(target) + by);
  const b = Math.min(view.height, bottom(target) + by);
  return { left, top, width: Math.max(0, r - left), height: Math.max(0, b - top) };
}

/** How many square pixels two boxes share. */
export function overlap(a: Box, b: Box): number {
  const width = Math.min(right(a), right(b)) - Math.max(a.left, b.left);
  const height = Math.min(bottom(a), bottom(b)) - Math.max(a.top, b.top);
  return width > 0 && height > 0 ? width * height : 0;
}

function clamp(value: number, low: number, high: number): number {
  return high < low ? low : Math.min(high, Math.max(low, value));
}

/** A position kept MARGIN inside the window (as far as the card fits at all). */
function inside(left: number, top: number, card: Size, view: Size): { left: number; top: number } {
  return {
    left: clamp(left, MARGIN, view.width - card.width - MARGIN),
    top: clamp(top, MARGIN, view.height - card.height - MARGIN),
  };
}

export interface CardPlace { left: number; top: number; side: Side | "middle" | "inside" }

/** How many square pixels of the given boxes a card standing at `at` covers. */
function coversOf(at: { left: number; top: number }, card: Size, boxes: readonly Box[]): number {
  return boxes.reduce((sum, box) => sum + overlap({ ...at, ...card }, box), 0);
}

/**
 * A place moved off the boxes to stay off, along one direction: past the
 * far edge of each box it lies on (a few rounds, as one box may lead onto
 * another). Not kept inside the window here: the caller checks that.
 */
function pushOff(at: { left: number; top: number }, card: Size, avoid: readonly Box[],
  toward: Side): { left: number; top: number } {
  let { left, top } = at;
  for (let round = 0; round <= avoid.length; round++) {
    const on = avoid.find((box) => overlap({ left, top, ...card }, box) > 0);
    if (!on) break;
    if (toward === "left") left = on.left - GAP - card.width;
    else if (toward === "right") left = right(on) + GAP;
    else if (toward === "above") top = on.top - GAP - card.height;
    else top = bottom(on) + GAP;
  }
  return { left, top };
}

/** Whether a place has the whole card inside the window, MARGIN in. */
function wholeInside(at: { left: number; top: number }, card: Size, view: Size): boolean {
  return at.left >= MARGIN - 0.5 && at.left + card.width <= view.width - MARGIN + 0.5
    && at.top >= MARGIN - 0.5 && at.top + card.height <= view.height - MARGIN + 0.5;
}

/**
 * A card that stands in the map (the welcome, the tracking step) but lies on
 * an open panel: moved sideways off it, to whichever side has room (the
 * nearer first). Kept where it was when neither has.
 */
function steerSideways(at: { left: number; top: number }, card: Size, view: Size,
  avoid: readonly Box[]): { left: number; top: number } {
  if (coversOf(at, card, avoid) === 0) return at;
  const ways = (["left", "right"] as const)
    .map((toward) => pushOff(at, card, avoid, toward))
    .filter((moved) => wholeInside(moved, card, view) && coversOf(moved, card, avoid) === 0)
    .sort((a, b) => Math.abs(a.left - at.left) - Math.abs(b.left - at.left));
  return ways[0] ?? at;
}

/**
 * Where the card stands. `ring` is the ring round the target (null: none),
 * `area` the map's box (the middle of it for the first step, the target of
 * the tracking step), `avoid` the boxes of the panels open at the moment
 * (Settings and the Map library, the ship and plane filter, the credits),
 * which the card stays off as far as it can. Beside a ring, the first side
 * in `sides` where the card fits whole inside the window and touches neither
 * the ring nor an open panel wins (on a side where a panel is in the way, the
 * card stands past the panel); failing that, the side where it covers the
 * least of the ring, then the least of the panels.
 */
export function placeCard(view: Size, card: Size, ring: Box | null, step: Pick<TourStep, "sides" | "placing">,
  area: Box, avoid: readonly Box[] = []): CardPlace {
  const panels = avoid.filter((box) => box.width > 0 && box.height > 0);
  if (step.placing === "middle" || ring === null) {
    const at = inside(area.left + (area.width - card.width) / 2, area.top + (area.height - card.height) / 2, card, view);
    return { ...steerSideways(at, card, view, panels), side: "middle" };
  }
  if (step.placing === "inside-top") {
    const at = inside(ring.left + (ring.width - card.width) / 2, ring.top + INSIDE, card, view);
    return { ...steerSideways(at, card, view, panels), side: "inside" };
  }
  const sides: readonly Side[] = step.sides.length > 0 ? step.sides : ["right", "left", "below", "above"];
  const tried: { place: CardPlace; covers: number; coversPanels: number }[] = [];
  for (const side of [...sides, ...(["right", "left", "below", "above"] as const).filter((one) => !sides.includes(one))]) {
    let start: { left: number; top: number };
    if (side === "right" || side === "left") {
      start = {
        left: side === "right" ? right(ring) + GAP : ring.left - GAP - card.width,
        top: ring.top + ring.height / 2 - card.height / 2,
      };
      // Up or down it is only kept inside the window: that does not move it onto the ring.
      start.top = inside(start.left, start.top, card, view).top;
    } else {
      start = {
        left: ring.left + ring.width / 2 - card.width / 2,
        top: side === "below" ? bottom(ring) + GAP : ring.top - GAP - card.height,
      };
      start.left = inside(start.left, start.top, card, view).left;
    }
    const pushed = pushOff(start, card, panels, side);
    const fits = (side === "right" || side === "left"
      ? pushed.left >= MARGIN - 0.5 && pushed.left + card.width <= view.width - MARGIN + 0.5
      : pushed.top >= MARGIN - 0.5 && pushed.top + card.height <= view.height - MARGIN + 0.5);
    const at = inside(pushed.left, pushed.top, card, view);
    const place: CardPlace = { ...at, side };
    const covers = overlap({ ...at, ...card }, ring);
    const coversPanels = coversOf(at, card, panels);
    if (fits && covers === 0 && coversPanels === 0) return place;
    tried.push({ place, covers, coversPanels });
    if (pushed.left !== start.left || pushed.top !== start.top) {
      // Past the panel there was no room: this side without moving off the panel, as a last choice.
      const plain = inside(start.left, start.top, card, view);
      tried.push({ place: { ...plain, side }, covers: overlap({ ...plain, ...card }, ring),
        coversPanels: coversOf(plain, card, panels) });
    }
  }
  tried.sort((a, b) => a.covers - b.covers || a.coversPanels - b.coversPanels);
  return tried[0]!.place;
}
