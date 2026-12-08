// The plain rules of camera groups (docs/ARCHITECTURE.md, "Cameras", "Cameras
// close together: groups"): which cameras lie too close on screen to be told
// apart, the shape and place of the ring menu that lets the user pick one,
// and the short names on it. No map, no page: tested without a browser.

import { KIND_WORDS, MODE_RANK, MODE_WORDS } from "./camlogic";
import type { Spot } from "./camlogic";
import type { CameraKind, CameraMarker, CameraMode } from "./protocol";

/** Spots closer together on screen than this (times the interface scale) share one group marker. */
export const GROUP_PIXELS = 24;
/** At most this many buttons stand in the ring; with more, one less and a "+N more" button. */
export const RING_AT_MOST = 8;
/** A name on the ring is shortened to this many characters. */
export const NAME_LETTERS = 20;
/** At most this many groups in view get a keyboard stop. */
export const KEYS_AT_MOST = 40;

/**
 * A group's badge on the map (the cameras' and the hazards' and news'
 * alike): its middle this far up and to the right of the marker's, its size
 * by the digits it holds, a dark disc with a light rim and white digits.
 */
export const BADGE_OFFSET = 9;
export const BADGE_SIZES = [0, 16, 19, 23];
export const BADGE_TEXT_SIZE = 10;
export const BADGE_FILL: [number, number, number, number] = [12, 20, 30, 245];
export const BADGE_RIM: [number, number, number, number] = [236, 242, 226, 255];
export const BADGE_INK: [number, number, number, number] = [255, 255, 255, 255];
/** The pointer rests on a group this long before its ring menu opens: passing over it opens nothing. */
export const GROUP_HOVER_MS = 140;
/** The ring menu closes when its marker has moved this far under it (the map following a ship). */
export const RING_DRIFT_PIXELS = 6;

// ---------------------------------------------------------------- gathering

/** A group of spots drawn as one marker. A spot alone is a group of one. */
export interface CameraGroup {
  /** The id of the camera drawn for the group: the head of its first (best) spot. */
  key: string;
  head: CameraMarker;
  /** Its spots, best first: the order of the ring menu. */
  spots: Spot[];
  /** Every camera of every spot. */
  count: number;
}

/** The map's own measure: the world is 512 pixels wide at zoom 0 and doubles with every level. */
const WORLD_PIXELS = 512;
const MERCATOR_LAT_AT_MOST = 85.0511;

/** Where a position lies in the map's own pixels at a zoom. */
export function worldPoint(lat: number, lon: number, zoom: number): [number, number] {
  const size = WORLD_PIXELS * 2 ** zoom;
  const clamped = Math.max(-MERCATOR_LAT_AT_MOST, Math.min(MERCATOR_LAT_AT_MOST, lat));
  const y = Math.log(Math.tan(Math.PI / 4 + (clamped * Math.PI) / 360));
  return [((lon + 180) / 360) * size, (0.5 - y / (2 * Math.PI)) * size];
}

const rankOf = (marker: CameraMarker): number => MODE_RANK[marker[3]] ?? 0;

/** Best first: the one Planeteer - MAATS can show most of itself, then by id. */
export function bestFirst(a: Spot, b: Spot): number {
  return rankOf(b.head) - rankOf(a.head) || (a.head[0] < b.head[0] ? -1 : a.head[0] > b.head[0] ? 1 : 0);
}

/**
 * Things gathered into groups by where they lie: each, best first (`best`),
 * joins the group whose first member lies nearest, if closer than `radius`
 * pixels, else it starts a group of its own. So no two groups' first members
 * (where the groups are drawn) lie closer than `radius`. A grid of
 * `radius`-sized cells keeps it to a few comparisons each. `pointOf` gives a
 * thing's place in pixels; `wrap` is the width of the world in those pixels,
 * so that two places either side of the 180 degree line are neighbours too
 * (Infinity: no wrapping, as on the screen). Groups come best first, their
 * members best first. Used for the cameras and for the hazards and the news
 * (markergrouplogic.ts).
 */
export function gatherNear<T>(items: readonly T[], best: (a: T, b: T) => number, pointOf: (item: T) => readonly [number, number],
  radius: number, wrap = Infinity): { head: T; members: T[] }[] {
  const cell = Math.max(1, radius);
  const wraps = Number.isFinite(wrap) && wrap > 0;
  const columns = wraps ? Math.max(1, Math.ceil(wrap / cell)) : 0;
  const column = (value: number): number => (wraps ? ((value % columns) + columns) % columns : value);
  interface Leader { head: T; members: T[]; x: number; y: number; }
  const grid = new Map<string, Leader[]>();
  const groups: Leader[] = [];
  for (const item of [...items].sort(best)) {
    const [x, y] = pointOf(item);
    const at = Math.floor(x / cell), row = Math.floor(y / cell);
    let nearest: Leader | undefined;
    let nearestDistance = Infinity;
    for (let dRow = -1; dRow <= 1; dRow++) {
      for (let dColumn = -1; dColumn <= 1; dColumn++) {
        // Across the 180 degree line two places may be neighbours too.
        for (const leader of grid.get(`${row + dRow},${column(at + dColumn)}`) ?? []) {
          const across = Math.abs(leader.x - x);
          const distance = Math.hypot(wraps ? Math.min(across, wrap - across) : across, leader.y - y);
          if (distance < radius && distance < nearestDistance) {
            nearest = leader;
            nearestDistance = distance;
          }
        }
      }
    }
    if (nearest) {
      nearest.members.push(item);
      continue;
    }
    const leader: Leader = { head: item, members: [item], x, y };
    groups.push(leader);
    const key = `${row},${column(at)}`;
    const list = grid.get(key);
    if (list) list.push(leader);
    else grid.set(key, [leader]);
  }
  return groups.map(({ head, members }) => ({ head, members }));
}

/**
 * The spots gathered into groups at a zoom: each spot, best first, joins the
 * nearest group whose first spot lies closer than `radius` pixels, else it
 * starts a group of its own. So no two groups' first spots (where the groups
 * are drawn) lie closer than `radius`. Groups come best first.
 */
export function groupSpots(spots: readonly Spot[], zoom: number, radius = GROUP_PIXELS): CameraGroup[] {
  return gatherNear(spots, bestFirst, (spot) => worldPoint(spot.head[1], spot.head[2], zoom), radius, WORLD_PIXELS * 2 ** zoom)
    .map(({ head, members }) => ({
      key: head.head[0], head: head.head, spots: members, count: members.reduce((sum, spot) => sum + spot.ids.length, 0),
    }));
}

/** What says two lists of groups are the same markers (so that nothing need be drawn anew). */
export function groupsKey(groups: readonly CameraGroup[]): string {
  return groups.map((group) => group.spots.map((spot) => spot.ids.join("+")).join("/")).join("|");
}

/** The number on a group's badge. */
export function badgeText(count: number): string {
  return count > 99 ? "99+" : String(count);
}

// ---------------------------------------------------------------- what the ring menu says

/** One button of the ring menu: one spot, named by the camera drawn for it. */
export interface RingEntry {
  id: string; kind: CameraKind; mode: CameraMode;
  /** null until it is known (markers may come without it). */
  name: string | null;
  /** How many cameras the spot holds (views from one mast). */
  count: number;
}

/** A group as the interface is told about it ("camera:groups", "camera:group"). */
export interface CameraGroupView {
  key: string;
  /** The marker, in page pixels. */
  x: number; y: number;
  count: number;
  /** It holds the camera on show. */
  chosen: boolean;
  cameras: RingEntry[];
}

/** How many buttons stand in the ring, and how many go into the "+N more" list. */
export function ringSplit(count: number, most = RING_AT_MOST): { ring: number; more: number } {
  return count <= most ? { ring: count, more: 0 } : { ring: most - 1, more: count - (most - 1) };
}

/**
 * A name made short enough for the ring: spaces tidied, and a long one cut at
 * a word (or inside a very long first word) with "…".
 */
export function shortName(name: string, most = NAME_LETTERS): string {
  const plain = name.replace(/\s+/g, " ").trim();
  const letters = [...plain];
  if (letters.length <= most) return plain;
  const cut = letters.slice(0, most - 1).join("");
  // A whole word that ends right at the cut is kept.
  const space = letters[most - 1] === " " ? cut.length : cut.lastIndexOf(" ");
  const kept = space >= most / 2 ? cut.slice(0, space) : cut;
  return `${kept.replace(/[\s,.;:/(–-]+$/, "")}…`;
}

/** The start of a name, at most `most` characters, ended at a word where it can be. */
function headOf(name: string, most: number): string {
  const letters = [...name];
  if (letters.length <= most) return name;
  const cut = letters.slice(0, most).join("");
  const space = letters[most] === " " ? cut.length : cut.lastIndexOf(" ");
  return (space >= most / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:/(–-]+$/, "");
}

/**
 * The words beside each button: the short name, or the kind where the name is
 * not known. Where shortening makes different names read the same ("Singapore
 * test camera 1", "... 6": both "Singapore test…"), the part that tells them
 * apart is kept and the middle given up ("Singapore…camera 6"). Where names
 * are the same, the second gets " 2", the third " 3".
 */
export function ringLabels(entries: readonly { name: string | null; kind: string }[], most = NAME_LETTERS,
  fallback: (kind: string) => string = (kind) => KIND_WORDS[kind as CameraKind] ?? KIND_WORDS.other): string[] {
  const named = entries.map((entry) => !!(entry.name && entry.name.trim()));
  const full = entries.map((entry, index) => (named[index] ? entry.name!.replace(/\s+/g, " ").trim() : fallback(entry.kind)));
  const labels = full.map((name, index) => (named[index] ? shortName(name, most) : name));
  const alike = new Map<string, number[]>();
  labels.forEach((label, index) => alike.set(label, [...(alike.get(label) ?? []), index]));
  for (const indexes of alike.values()) {
    const names = [...new Set(indexes.map((index) => full[index]!))];
    if (names.length < 2) continue;
    // Where the names part: back to the start of that word, and one word more for sense.
    let common = 0;
    while (names.every((name) => name[common] !== undefined && name[common] === names[0]![common])) common++;
    const wordStart = names[0]!.lastIndexOf(" ", common - 1) + 1;
    const from = wordStart > 1 ? names[0]!.lastIndexOf(" ", wordStart - 2) + 1 : 0;
    for (const index of indexes) {
      const tail = shortName(full[index]!.slice(from), Math.max(8, most - 6));
      const room = most - 1 - [...tail].length;
      const head = from > 0 && room >= 4 ? headOf(full[index]!, room) : "";
      labels[index] = from === 0 ? tail : `${head}…${tail}`;
    }
    if (new Set(indexes.map((index) => labels[index])).size < names.length) {
      // No word to cut at ("AAAA…A1", "AAAA…A2"): the start, and the letters where they part.
      const parting = [...names[0]!.slice(0, common)].length;
      const keep = Math.max(4, most - 6);
      for (const index of indexes) {
        const letters = [...full[index]!];
        if (letters.length <= most) {
          labels[index] = full[index]!;
          continue;
        }
        const start = Math.max(0, Math.min(parting - 3, letters.length - keep));
        const rest = start + keep < letters.length;
        const middle = letters.slice(start, start + keep).join("");
        const headLength = most - 1 - keep - (rest ? 1 : 0);
        // Where they part near the start, the start is enough.
        labels[index] = start <= headLength ? `${letters.slice(0, most - 1).join("")}…`
          : `${letters.slice(0, headLength).join("")}…${middle}${rest ? "…" : ""}`;
      }
    }
  }
  const seen = new Map<string, number>();
  return labels.map((label, index) => {
    const times = (seen.get(label) ?? 0) + 1;
    seen.set(label, times);
    if (times === 1) return label;
    const again = named[index] ? shortName(full[index]!, most - 2) : label;
    return `${again} ${times}`;
  });
}

/** The full words of a button: its tooltip and its screen-reader name. */
export function entryWords(entry: RingEntry): string {
  const kind = KIND_WORDS[entry.kind] ?? KIND_WORDS.other;
  const shows = (MODE_WORDS[entry.mode] ?? "").toLowerCase();
  const name = entry.name && entry.name.trim() ? entry.name.trim() : kind;
  return `${name}. ${kind}, ${shows}${entry.count > 1 ? `, ${entry.count} views here` : ""}`;
}

/** The words of a group's keyboard stop and of its ring menu. */
export function groupWords(count: number): string {
  return `${count} cameras close together: choose one`;
}

/** Where the keyboard goes in the ring for a key, or null for a key that is not the ring's. */
export function ringStep(index: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === "ArrowRight" || key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

// ---------------------------------------------------------------- where the ring menu goes

/** A rectangle on the page, in pixels. */
export interface Rect { left: number; top: number; right: number; bottom: number; }

/** The sizes of the ring menu, in pixels. */
export interface RingSizes {
  /** A button's width (they are round). */
  button: number;
  /** The least room between two buttons. */
  gap: number;
  /** Between a button and its words. */
  labelGap: number;
  labelHeight: number;
}

/** A whole ring, a half or a quarter ring, or (where no ring fits) a short column beside the marker. */
export type RingShape = "ring" | "half" | "quarter" | "column";

/** The ring may grow (to keep its words off each other) to this many button widths across its middle, no more: it stays small. */
export const RADIUS_BUTTONS_AT_MOST = 3.5;
/** The ring keeps this far inside the map and away from whatever stands over the map. */
export const CLEARANCE = 6;
/** Where the ring must be moved, the places tried lie this many pixels apart. */
const SHIFT_STEP = 8;
/** Moved no farther than this, the ring still stands round its marker (no line joins them). */
const NUDGE_PIXELS = 12;

export interface RingPlace {
  shape: RingShape;
  /** The middle of the ring: the marker, unless the ring had to be moved. */
  cx: number; cy: number;
  radius: number;
  /** A button's width. */
  button: number;
  /** Each button's middle, and which side of it its words are on. */
  items: { x: number; y: number; side: "left" | "right" | "above" | "below" }[];
  /** Each button's words. */
  labels: Rect[];
  /** Everything together. */
  box: Rect;
  /** The ring stands away from the marker: a line joins the two. */
  moved: boolean;
}

/**
 * Where the words of a button go: beside it on the side away from the middle,
 * or above or below it at the top and the foot of the ring. A half or quarter
 * ring that opens sideways keeps them all on the side it opens to: away from the edge.
 */
function sideOf(angle: number, shape: RingShape, facing: number): RingPlace["items"][number]["side"] {
  const dx = Math.cos(angle);
  if (Math.abs(dx) < 0.15) {
    if (shape !== "ring" && Math.abs(Math.cos(facing)) > 0.5) return Math.cos(facing) > 0 ? "right" : "left";
    return Math.sin(angle) < 0 ? "above" : "below";
  }
  return dx > 0 ? "right" : "left";
}

function overlap(a: Rect, b: Rect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function union(rects: readonly Rect[]): Rect {
  return {
    left: Math.min(...rects.map((rect) => rect.left)), top: Math.min(...rects.map((rect) => rect.top)),
    right: Math.max(...rects.map((rect) => rect.right)), bottom: Math.max(...rects.map((rect) => rect.bottom)),
  };
}

/** Every button and every name of a place, as rectangles. */
export function ringParts(place: RingPlace): Rect[] {
  const half = place.button / 2;
  return [
    ...place.items.map((item) => ({ left: item.x - half, top: item.y - half, right: item.x + half, bottom: item.y + half })),
    ...place.labels,
  ];
}

/** A place made whole: the words beside each button, and the box round everything. */
function laidOut(shape: RingShape, cx: number, cy: number, radius: number, items: RingPlace["items"],
  widths: readonly number[], sizes: RingSizes): RingPlace {
  const half = sizes.button / 2;
  const h = sizes.labelHeight;
  const labels = items.map((item, index) => {
    const width = widths[index]!;
    if (item.side === "right") return { left: item.x + half + sizes.labelGap, top: item.y - h / 2, right: item.x + half + sizes.labelGap + width, bottom: item.y + h / 2 };
    if (item.side === "left") return { left: item.x - half - sizes.labelGap - width, top: item.y - h / 2, right: item.x - half - sizes.labelGap, bottom: item.y + h / 2 };
    const top = item.side === "above" ? item.y - half - sizes.labelGap - h : item.y + half + sizes.labelGap;
    return { left: item.x - width / 2, top, right: item.x + width / 2, bottom: top + h };
  });
  const place: RingPlace = { shape, cx, cy, radius, button: sizes.button, items, labels, box: { left: cx, top: cy, right: cx, bottom: cy }, moved: false };
  place.box = union([...ringParts(place), place.box]);
  return place;
}

/** Whether any button or name lies on another. */
function clashes(place: RingPlace): boolean {
  const parts = ringParts(place);
  return parts.some((part, i) => parts.some((other, j) => j > i && overlap(part, other)));
}

/**
 * One shape round (cx, cy): the buttons spread over `span` radians, centred on
 * `facing`. The ring grows until no words lie on each other, up to
 * RADIUS_BUTTONS_AT_MOST buttons; a shape that would have to grow more is no
 * shape for these names (null).
 */
function shapeAt(shape: Exclude<RingShape, "column">, facing: number, span: number, cx: number, cy: number,
  widths: readonly number[], sizes: RingSizes): RingPlace | null {
  const count = widths.length;
  const pitch = sizes.button + sizes.gap;
  const most = sizes.button * RADIUS_BUTTONS_AT_MOST;
  // Clear of the marker and its badge.
  let radius = Math.max(sizes.button * 1.2,
    shape === "ring" ? (count * pitch) / (2 * Math.PI) : count > 1 ? ((count - 1) * pitch) / span : 0);
  const angles = widths.map((_, index) => (shape === "ring"
    ? -Math.PI / 2 + (index * 2 * Math.PI) / count
    : count === 1 ? facing : facing - span / 2 + (index * span) / (count - 1)));
  for (;;) {
    if (radius > most + 0.01) return null;
    const items = angles.map((angle) => ({
      x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius, side: sideOf(angle, shape, facing),
    }));
    const place = laidOut(shape, cx, cy, radius, items, widths, sizes);
    if (!clashes(place)) return place;
    if (radius >= most) return null;
    radius = Math.min(most, radius * 1.15);
  }
}

/**
 * A short column of buttons beside the marker (`toward` 1: to its right, -1:
 * to its left), the words on the far side: for an edge or a corner, where no
 * ring fits without growing large. `hang` 0: level with the marker in its
 * middle; 1: its first button level with the marker, the rest below; -1: the
 * rest above.
 */
function columnAt(toward: 1 | -1, hang: -1 | 0 | 1, cx: number, cy: number, widths: readonly number[], sizes: RingSizes): RingPlace {
  const pitch = Math.max(sizes.button, sizes.labelHeight) + sizes.gap;
  const reach = sizes.button * 1.2;
  const x = cx + toward * reach;
  const last = widths.length - 1;
  const first = hang === 0 ? last / 2 : hang > 0 ? 0 : last;
  const items = widths.map((_, index) => ({
    x, y: cy + (index - first) * pitch, side: toward > 0 ? "right" as const : "left" as const,
  }));
  return laidOut("column", cx, cy, reach, items, widths, sizes);
}

/** The same place, moved by (dx, dy). */
function moveBy(place: RingPlace, dx: number, dy: number): RingPlace {
  const shift = (rect: Rect): Rect => ({ left: rect.left + dx, top: rect.top + dy, right: rect.right + dx, bottom: rect.bottom + dy });
  return {
    ...place, cx: place.cx + dx, cy: place.cy + dy, moved: dx !== 0 || dy !== 0,
    items: place.items.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy })),
    labels: place.labels.map(shift), box: shift(place.box),
  };
}

/** Whether a place, moved by (dx, dy), lies wholly in `area` with no button or name on any of `blocked`. */
function clearAt(place: RingPlace, parts: readonly Rect[], dx: number, dy: number, area: Rect, blocked: readonly Rect[]): boolean {
  const { box } = place;
  if (box.left + dx < area.left - 0.5 || box.right + dx > area.right + 0.5
    || box.top + dy < area.top - 0.5 || box.bottom + dy > area.bottom + 0.5) return false;
  for (const thing of blocked) {
    const moved = { left: thing.left - dx, top: thing.top - dy, right: thing.right - dx, bottom: thing.bottom - dy };
    if (!overlap(box, moved)) continue;
    if (parts.some((part) => overlap(part, moved))) return false;
  }
  return true;
}

/** The steps from `from` to `to`, the nearest to nothing first (0 itself where it is among them). */
function stepsNearestFirst(from: number, to: number): number[] {
  const steps = new Set<number>([Math.max(from, Math.min(to, 0)), from, to]);
  for (let at = Math.ceil(from / SHIFT_STEP) * SHIFT_STEP; at <= to; at += SHIFT_STEP) steps.add(at);
  return [...steps].sort((a, b) => Math.abs(a) - Math.abs(b));
}

/**
 * Where the ring menu goes for a marker at (x, y), in `area` (the map, less
 * CLEARANCE at its edges) and off everything in `over` (what stands over the
 * map: the banner, the "Center on" button, panels; also one that lies over
 * the marker itself, where the ring is then moved out from under it):
 *
 *   1. the whole ring round the marker; else a half ring, then a quarter ring,
 *      opening to where there is most room; else a short column beside the
 *      marker, on the side with more room (level with it, then hanging down
 *      or up). None of them grows past RADIUS_BUTTONS_AT_MOST buttons: it
 *      stays small.
 *   2. where none of those fits as it is, the one that needs the shortest move
 *      to lie wholly inside and off everything, moved there, never over the
 *      marker itself (`moved` where that is more than NUDGE_PIXELS: a line
 *      joins it to the marker);
 *   3. where even that fails (a map too small for the column), the column,
 *      pushed inside the area on all four sides.
 *
 * `widths` are the widths of the buttons' words, in ring order.
 */
export function placeRing(x: number, y: number, widths: readonly number[], area: Rect, sizes: RingSizes,
  over: readonly Rect[] = []): RingPlace {
  const blocked = over
    .filter((thing) => thing.right > thing.left && thing.bottom > thing.top)
    .map((thing) => ({ left: thing.left - CLEARANCE, top: thing.top - CLEARANCE, right: thing.right + CLEARANCE, bottom: thing.bottom + CLEARANCE }));
  const room = { right: area.right - x, left: x - area.left, down: area.bottom - y, up: y - area.top };
  const halves: [number, number][] = [
    [0, room.right], [Math.PI, room.left], [Math.PI / 2, room.down], [-Math.PI / 2, room.up],
  ];
  const quarters: [number, number][] = [
    [Math.PI / 4, Math.min(room.right, room.down)], [(3 * Math.PI) / 4, Math.min(room.left, room.down)],
    [(-3 * Math.PI) / 4, Math.min(room.left, room.up)], [-Math.PI / 4, Math.min(room.right, room.up)],
  ];
  const byRoom = (list: [number, number][]) => [...list].sort((a, b) => b[1] - a[1]).map(([facing]) => facing);
  const hangs = room.down >= room.up ? [0, 1, -1] as const : [0, -1, 1] as const;
  const columns = (room.right >= room.left ? [1, -1] as const : [-1, 1] as const)
    .flatMap((toward) => hangs.map((hang) => columnAt(toward, hang, x, y, widths, sizes)));
  const candidates = [
    shapeAt("ring", 0, 2 * Math.PI, x, y, widths, sizes),
    ...byRoom(halves).map((facing) => shapeAt("half", facing, Math.PI, x, y, widths, sizes)),
    ...byRoom(quarters).map((facing) => shapeAt("quarter", facing, Math.PI / 2, x, y, widths, sizes)),
    ...columns,
  ].filter((place): place is RingPlace => place !== null);
  const partsOf = candidates.map(ringParts);
  const fitting = candidates.findIndex((place, index) => clearAt(place, partsOf[index]!, 0, 0, area, blocked));
  if (fitting >= 0) return candidates[fitting]!;
  // Moved: the shortest way inside and off everything, and never over the marker (nor its badge).
  const marker = GROUP_PIXELS * 0.6;
  const keepOff = [...blocked, { left: x - marker, top: y - marker, right: x + marker, bottom: y + marker }];
  let best: { index: number; dx: number; dy: number; distance: number } | null = null;
  for (let index = 0; index < candidates.length; index++) {
    const { box } = candidates[index]!;
    const dxFrom = area.left - box.left, dxTo = area.right - box.right;
    const dyFrom = area.top - box.top, dyTo = area.bottom - box.bottom;
    if (dxFrom > dxTo || dyFrom > dyTo) continue;
    const dys = stepsNearestFirst(dyFrom, dyTo);
    for (const dx of stepsNearestFirst(dxFrom, dxTo)) {
      if (best && Math.abs(dx) >= best.distance) break;
      for (const dy of dys) {
        const distance = Math.hypot(dx, dy);
        if (best && distance >= best.distance) break;
        if (clearAt(candidates[index]!, partsOf[index]!, dx, dy, area, keepOff)) {
          best = { index, dx, dy, distance };
          break;
        }
      }
    }
  }
  if (best) {
    const { index, dx, dy } = best;
    // Moved a few pixels only, it still stands round its marker: no line.
    return { ...moveBy(candidates[index]!, dx, dy), moved: Math.hypot(dx, dy) > NUDGE_PIXELS };
  }
  // Nothing fits anywhere: the column, pushed inside on every side (the top and the left first, where it is too big).
  const column = columns[0]!;
  const { box } = column;
  const dx = box.right - box.left > area.right - area.left ? area.left - box.left
    : Math.max(area.left - box.left, Math.min(0, area.right - box.right));
  const dy = box.bottom - box.top > area.bottom - area.top ? area.top - box.top
    : Math.max(area.top - box.top, Math.min(0, area.bottom - box.bottom));
  return { ...moveBy(column, dx, dy), moved: true };
}

/** The part of the map the ring menu may use: the map less CLEARANCE at its edges. */
export function ringArea(map: Rect, margin = CLEARANCE): Rect {
  return { left: map.left + margin, top: map.top + margin, right: map.right - margin, bottom: map.bottom - margin };
}

/** How far (x, y) lies from the line from (ax, ay) to (bx, by). */
function fromSegment(x: number, y: number, ax: number, ay: number, bx: number, by: number): number {
  const lx = bx - ax, ly = by - ay;
  const length = lx * lx + ly * ly;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * lx + (y - ay) * ly) / length));
  return Math.hypot(x - (ax + t * lx), y - (ay + t * ly));
}

/**
 * Whether the pointer at (x, y) still means the ring menu: on its marker, on
 * a button or its words (or within `margin` of them), or on the way from the
 * marker to a button (and, when the ring was moved, on the line to it). Not
 * the rest of the ring's outline: a pointer passing by is not held.
 */
export function inKeepZone(x: number, y: number, place: RingPlace, markerX: number, markerY: number, margin = 12): boolean {
  if (Math.hypot(x - markerX, y - markerY) <= GROUP_PIXELS) return true;
  const near = (rect: Rect): boolean =>
    x >= rect.left - margin && x <= rect.right + margin && y >= rect.top - margin && y <= rect.bottom + margin;
  if (ringParts(place).some(near)) return true;
  const lane = place.button / 2 + margin;
  if (place.items.some((item) => fromSegment(x, y, markerX, markerY, item.x, item.y) <= lane)) return true;
  return place.moved && fromSegment(x, y, markerX, markerY, place.cx, place.cy) <= lane;
}

/**
 * Which groups get a keyboard stop: those in `view`, at most `most`, the
 * nearest to (cx, cy) first; given back in reading order (rows of
 * GROUP_PIXELS, then left to right), the order the Tab key goes through them.
 */
export function keyStops<T extends { x: number; y: number }>(groups: readonly T[], view: Rect, cx: number, cy: number,
  most = KEYS_AT_MOST): T[] {
  return groups
    .filter((group) => group.x >= view.left && group.x <= view.right && group.y >= view.top && group.y <= view.bottom)
    .sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))
    .slice(0, most)
    .sort((a, b) => Math.floor(a.y / GROUP_PIXELS) - Math.floor(b.y / GROUP_PIXELS) || a.x - b.x);
}
