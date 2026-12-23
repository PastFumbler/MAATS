// The ring menu of a group of markers too close on the map to be pointed at
// one by one: the cameras' (ui/camgroups.ts; docs/ARCHITECTURE.md, "Cameras
// close together: groups") and the hazards' and news' (ui/markergroups.ts;
// "Hazards and news close together: groups") work the same way, and this is
// that way. The map side says a group is to open; a small ring of round
// buttons opens round its marker, one per marker of the group, with its name
// beside it. Up to eight stand in the ring; with more, seven and "+N more",
// which opens a short list. Picking one does exactly what a click on that
// marker alone would do.
//
// It stays small, inside the map and off whatever stands over it (a half or a
// quarter ring at the edges, a short column beside the marker where no ring
// fits, moved with a line to its marker only where nothing fits as it is). It
// opens when the pointer rests on the group for a moment, and closes on Esc,
// when the pointer has left the marker, the buttons and the way between them
// for a moment, on a press elsewhere, on the mouse wheel (which zooms the map
// as anywhere else), when the map moves (the map side says so), when one is
// picked, and when another group's ring opens: one ring at a time. For the
// keyboard, every group in view has an unseen stop over its marker, right
// after the map in Tab order: Enter opens the ring there.

import {
  CLEARANCE, inKeepZone, keyStops, placeRing, ringArea, ringLabels, ringSplit, ringStep,
} from "../camgrouplogic";
import type { Rect, RingPlace } from "../camgrouplogic";
import { byId, el } from "./kit";

/** The pointer may be outside the ring this long before it closes: time to travel to a button. */
const GRACE_MS = 300;
/** A name in the "+N more" list may be this long before it is shortened. */
const LIST_NAME_LETTERS = 32;
/** Whatever stands over (or beside) the map, which the ring must not lie on or under. */
const OVER_THE_MAP = [
  "#alerts", "#dock-handle", "#map-center", "#area-news", "#source-notes", "#ship-filter-note", "#plane-filter-note", "#ship-filter",
  "#market-card",
  // The new look's slots (stage R1; both are hidden while they show nothing, so an empty one is not kept off).
  "#slot-notes", "#slot-alert",
  // The tracking strip (stage R1): over the top of the side panel; kept off in case it ever stands over the map.
  "#tracking",
  "#market-chart", "#settings-panel", "#credits-panel", "#camera-sources", "#details",
  // The Feeds pop-up (stage R1): over the bottom left of the map while it is open.
  "#feeds-popup",
  // The map's own buttons, its scale and the place bar (stage R1): at the bottom of the map.
  "#map-controls", "#scale", "#place-bar",
  // The right-click menu (stage R1): it closes a ring as it opens, but a ring may open under it afterwards.
  "#context-menu",
];

/** A group as the map side tells it: where its marker is on the page, and whether it holds what is on show. */
export interface RingGroup { key: string; x: number; y: number; count: number; chosen: boolean; }
/** How a ring was opened. */
export type RingVia = "hover" | "click" | "key";

/** What makes one kind of ring menu: its page elements, its words, and what its buttons show and do. */
export interface RingMenuOptions<G extends RingGroup, E> {
  /** The ids of the stops' box, the ring, its line, the "+N more" list and the list's rows. */
  ids: { keys: string; ring: string; line: string; more: string; moreList: string };
  /** The class of a keyboard stop. */
  stopClass: string;
  /** The data attribute naming a button's marker ("camera": data-camera). */
  dataKey: string;
  /** The buttons of a group, best first. */
  entries(group: G): readonly E[];
  /** What names a button (its data attribute). */
  idOf(entry: E): string;
  /** The words the ring's labels are made from: a name (null where not known) and the words to use instead. */
  labelOf(entry: E): { name: string | null; kind: string };
  /** The words in place of a missing name. */
  fallback?(kind: string): string;
  /** A button's tooltip and screen-reader name. */
  words(entry: E): string;
  /** Draws the button's glyph into its disc (and marks the button as it needs). */
  dress(disc: HTMLElement, item: HTMLButtonElement, entry: E): void;
  /** How many the marker holds (a small count on the button where more than one). */
  countOf(entry: E): number;
  /** The words of a group's ring and stop. */
  groupWords(group: G): string;
  /** The words of a stop whose group holds what is on show, added to groupWords. */
  chosenWords: string;
  /** The words of "+N more". */
  moreWords(rest: readonly E[]): string;
  /** Whether a button's marker is on show (marked in the ring). */
  isChosen(entry: E): boolean;
  /** Picks a button: does what a click on its marker alone would do. */
  pick(entry: E): void;
  /** The ring was closed here: the map side is told (the group's event with null). */
  closed(): void;
  /** Enter on a stop: the map side is asked to open the group's ring (its event, via "key"). */
  openFromKey(group: G): void;
  /** Names the map side did not have are asked for; `renamed` is called once they are in. */
  askNames?(entries: readonly E[], renamed: () => void): void;
}

/** What the ring menu offers the module that made it. */
export interface RingMenu<G extends RingGroup> {
  /** The map side said: open this group's ring. */
  show(next: G & { via: RingVia }): void;
  /** The map side said: closed (nothing is told back). True if it was open. */
  hide(): boolean;
  /** Esc: the "+N more" list first, then the ring, the keyboard back to the group's stop. True if something closed. */
  shut(fromEscape: boolean): boolean;
  /** The groups in view, for their keyboard stops. */
  setGroups(groups: readonly G[]): void;
  /** What is on show changed: the ring marks it anew. */
  redraw(): void;
}

/** Every ring menu of the page: only one may be open at a time. */
const menus: { hide(): boolean; closed(): void }[] = [];

export function createRingMenu<G extends RingGroup, E>(options: RingMenuOptions<G, E>): RingMenu<G> {
  const keys = byId(options.ids.keys);
  const ring = byId(options.ids.ring);
  const line = byId(options.ids.line);
  const more = byId(options.ids.more);
  const moreList = byId(options.ids.moreList);
  const mapBox = byId("map");
  const dataKey = options.dataKey;

  const stops = new Map<string, HTMLButtonElement>();
  type Open = G & { via: RingVia };
  let open: Open | null = null;
  let place: RingPlace | null = null;
  let items: HTMLButtonElement[] = [];
  let listItems: HTMLButtonElement[] = [];
  let graceTimer: number | undefined;
  let groups: readonly G[] = [];

  const rect = (node: Element): Rect => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  };
  const labels = (entries: readonly E[], most?: number): string[] =>
    ringLabels(entries.map((entry) => options.labelOf(entry)), most, options.fallback);

  /** A round button with the marker's glyph, as on the map. */
  function button(entry: E, label: string, chosen: boolean, className: string): HTMLButtonElement {
    const item = el("button", className);
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.dataset[dataKey] = options.idOf(entry);
    const words = options.words(entry);
    item.setAttribute("aria-label", words);
    item.dataset.tip = words;
    const disc = el("span", "ring-disc");
    options.dress(disc, item, entry);
    const count = options.countOf(entry);
    if (count > 1) disc.append(el("span", "ring-views", String(count)));
    item.append(disc, el("span", "ring-label", label));
    if (chosen) item.setAttribute("aria-current", "true");
    item.addEventListener("click", () => pick(entry));
    return item;
  }

  function pick(entry: E): void {
    // A mouse's click leaves the focus on the button it clicked, with no ring drawn: that is not the keyboard.
    const active = document.activeElement;
    const hadKeyboard = active !== null && (ring.contains(active) || more.contains(active)) && active.matches(":focus-visible");
    const key = open?.key ?? null;
    if (close()) options.closed();
    if (hadKeyboard && key) focusStop(key);
    options.pick(entry);
  }

  /** The keyboard back to a group's stop (or to the map, where the stop is gone). */
  function focusStop(key: string): void {
    const stop = stops.get(key);
    (stop ?? document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas"))?.focus({ preventScroll: true });
  }

  /** The part of the map the ring may use, and what stands over it (which the ring keeps off). */
  function space(): { area: Rect; over: Rect[] } {
    const over: Rect[] = [];
    for (const selector of OVER_THE_MAP) {
      const node = document.querySelector(selector);
      if (node instanceof HTMLElement && !node.hidden && node.getClientRects().length > 0) over.push(rect(node));
    }
    return { area: ringArea(rect(mapBox)), over };
  }

  /** Builds the ring for the group now open, measures it, and puts each button in its place. */
  function draw(): void {
    if (!open) return;
    const group = open;
    const entries = options.entries(group);
    const { ring: inRing, more: inList } = ringSplit(entries.length);
    const shown = entries.slice(0, inRing);
    const names = labels(shown);
    items = shown.map((entry, index) => button(entry, names[index]!, options.isChosen(entry), "ring-item"));
    if (inList > 0) {
      const rest = entries.slice(inRing);
      const extra = el("button", "ring-item ring-more");
      extra.type = "button";
      extra.setAttribute("role", "menuitem");
      extra.setAttribute("aria-haspopup", "menu");
      extra.setAttribute("aria-expanded", "false");
      extra.setAttribute("aria-label", options.moreWords(rest));
      extra.dataset.tip = options.moreWords(rest);
      const disc = el("span", "ring-disc", `+${inList}`);
      extra.append(disc, el("span", "ring-label", "more"));
      // Among the rest is the one on show: the button says so.
      if (rest.some((entry) => options.isChosen(entry))) extra.setAttribute("aria-current", "true");
      extra.addEventListener("click", () => toggleList(extra));
      items.push(extra);
    }
    ring.setAttribute("aria-label", options.groupWords(group));
    ring.replaceChildren(line, ...items);
    ring.dataset.via = group.via;
    // Measured before it is seen: the words' widths decide the ring's shape.
    ring.style.visibility = "hidden";
    ring.hidden = false;
    const size = items[0]?.querySelector(".ring-disc")?.getBoundingClientRect().width ?? 30;
    const labelHeight = items[0]?.querySelector(".ring-label")?.getBoundingClientRect().height ?? 18;
    const widths = items.map((item) => item.querySelector(".ring-label")?.getBoundingClientRect().width ?? 0);
    const { area, over } = space();
    place = placeRing(group.x, group.y, widths, area,
      { button: size, gap: Math.round(size * 0.3), labelGap: 4, labelHeight }, over);
    ring.dataset.shape = place.shape;
    ring.dataset.moved = String(place.moved);
    items.forEach((item, index) => {
      const at = place!.items[index]!;
      item.style.transform = `translate(${Math.round(at.x - size / 2)}px, ${Math.round(at.y - size / 2)}px)`;
      item.dataset.side = at.side;
    });
    // A ring moved away from its marker is joined to it by a thin line.
    line.hidden = !place.moved;
    if (place.moved) {
      const dx = place.cx - group.x, dy = place.cy - group.y;
      line.style.width = `${Math.hypot(dx, dy)}px`;
      line.style.transform = `translate(${group.x}px, ${group.y}px) rotate(${Math.atan2(dy, dx)}rad)`;
    }
    ring.style.visibility = "";
  }

  /** The "+N more" list beside its button, inside the free part of the map. */
  function toggleList(extra: HTMLButtonElement): void {
    if (!more.hidden) {
      hideList();
      extra.focus({ preventScroll: true });
      return;
    }
    if (!open) return;
    const entries = options.entries(open);
    const rest = entries.slice(ringSplit(entries.length).ring);
    const names = labels(rest, LIST_NAME_LETTERS);
    listItems = rest.map((entry, index) => button(entry, names[index]!, options.isChosen(entry), "ring-row"));
    moreList.replaceChildren(...listItems.map((item) => {
      const row = el("li");
      row.setAttribute("role", "none");
      row.append(item);
      return row;
    }));
    more.setAttribute("aria-label", options.moreWords(rest));
    more.style.visibility = "hidden";
    more.hidden = false;
    const at = extra.getBoundingClientRect();
    const { area: free, over } = space();
    const width = more.offsetWidth, height = more.offsetHeight;
    // Next to its button, level with it: beside the whole ring (never on it) on the button's side, then the
    // other side, then below and above the ring; else right beside the button itself. Never on the group's
    // marker nor on what stands over the map. Where none has room, the first, kept inside the map.
    const box = place?.box ?? { left: at.left, top: at.top, right: at.right, bottom: at.bottom };
    const bx = at.left + at.width / 2, by = at.top + at.height / 2;
    const cx = place?.cx ?? open.x;
    const level = by - height / 2;
    const leftSide = { left: box.left - 8 - width, top: level };
    const rightSide = { left: box.right + 8, top: level };
    const sides = bx < cx ? [leftSide, rightSide] : [rightSide, leftSide];
    const nextTo = bx < cx ? [{ left: at.left - 8 - width, top: level }, { left: at.right + 8, top: level }]
      : [{ left: at.right + 8, top: level }, { left: at.left - 8 - width, top: level }];
    const choices = [...sides, { left: bx - width / 2, top: box.bottom + 8 }, { left: bx - width / 2, top: box.top - 8 - height },
      ...nextTo];
    const marker: Rect = { left: open.x - 16, top: open.y - 16, right: open.x + 16, bottom: open.y + 16 };
    const keepOff = [marker, ...over.map((thing) => ({
      left: thing.left - CLEARANCE, top: thing.top - CLEARANCE, right: thing.right + CLEARANCE, bottom: thing.bottom + CLEARANCE,
    }))];
    const nudged = (choice: { left: number; top: number }) => ({
      left: Math.max(free.left, Math.min(choice.left, free.right - width)),
      top: Math.max(free.top, Math.min(choice.top, free.bottom - height)),
    });
    const fits = (choice: { left: number; top: number }): boolean => {
      // A little up or down to stay inside is fine; sideways it would cover the ring.
      const kept = nudged(choice);
      if (Math.abs(kept.left - choice.left) > 0.5 || kept.top + height > free.bottom + 0.5) return false;
      const list = { left: kept.left, top: kept.top, right: kept.left + width, bottom: kept.top + height };
      return !keepOff.some((thing) => thing.left < list.right && list.left < thing.right && thing.top < list.bottom && list.top < thing.bottom);
    };
    const { left, top } = nudged(choices.find(fits) ?? choices[0]!);
    more.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    more.style.visibility = "";
    extra.setAttribute("aria-expanded", "true");
    askNames(rest);
    if (extra.matches(":focus-visible") || ring.dataset.via === "key") listItems[0]?.focus({ preventScroll: true });
  }

  function hideList(): void {
    more.hidden = true;
    listItems = [];
    moreList.replaceChildren();
    ring.querySelector(".ring-more")?.setAttribute("aria-expanded", "false");
  }

  /** Names the map side did not have are asked for; the ring is drawn again once they are in. */
  function askNames(entries: readonly E[]): void {
    if (!options.askNames) return;
    const key = open?.key;
    options.askNames(entries, () => {
      if (!open || open.key !== key) return;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset[dataKey] : undefined;
      const listOpen = !more.hidden;
      draw();
      if (listOpen) {
        const extra = ring.querySelector<HTMLButtonElement>(".ring-more");
        if (extra) toggleList(extra);
      }
      if (focused) {
        const value = CSS.escape(focused);
        document.querySelector<HTMLElement>(`#${options.ids.ring} [data-${dataKey}="${value}"], #${options.ids.more} [data-${dataKey}="${value}"]`)
          ?.focus({ preventScroll: true });
      }
    });
  }

  function show(next: Open): void {
    // The same group once more (a click after the pointer opened it): it now stays until it is closed.
    if (open && open.key === next.key && Math.abs(open.x - next.x) < 1 && Math.abs(open.y - next.y) < 1) {
      if (next.via !== "hover") {
        open = { ...open, via: next.via };
        ring.dataset.via = next.via;
      }
      if (next.via === "key") items[0]?.focus({ preventScroll: true });
      return;
    }
    // One ring at a time: another menu's closes, and its map side is told.
    for (const other of menus) {
      if (other !== self && other.hide()) other.closed();
    }
    hideList();
    open = next;
    clearTimeout(graceTimer);
    graceTimer = undefined;
    draw();
    const entries = options.entries(next);
    askNames(entries.slice(0, ringSplit(entries.length).ring));
    if (next.via === "key") items[0]?.focus({ preventScroll: true });
  }

  function close(): boolean {
    clearTimeout(graceTimer);
    graceTimer = undefined;
    if (!open) return false;
    open = null;
    place = null;
    items = [];
    hideList();
    ring.hidden = true;
    ring.replaceChildren(line);
    return true;
  }

  function shut(fromEscape: boolean): boolean {
    const key = open?.key ?? null;
    // Esc is the keyboard's own; else the focus a mouse's click left in the ring is not the keyboard's.
    const active = document.activeElement;
    const hadKeyboard = active !== null && (ring.contains(active) || more.contains(active))
      && (fromEscape || active.matches(":focus-visible"));
    if (!more.hidden && fromEscape && more.contains(document.activeElement)) {
      // One step back at a time: the list first, back to its button.
      hideList();
      ring.querySelector<HTMLElement>(".ring-more")?.focus({ preventScroll: true });
      return true;
    }
    if (!close()) return false;
    options.closed();
    if (hadKeyboard && key) focusStop(key);
    return true;
  }

  // The keyboard stops: one unseen button over each group in view, while the map rests.
  function setGroups(told: readonly G[]): void {
    groups = told;
    const map = rect(mapBox);
    const kept = keyStops(told, map, (map.left + map.right) / 2, (map.top + map.bottom) / 2);
    const hadFocus = keys.contains(document.activeElement);
    const wanted = new Set(kept.map((group) => group.key));
    for (const [key, stop] of stops) {
      if (wanted.has(key)) continue;
      stop.remove();
      stops.delete(key);
    }
    const ordered = kept.map((group) => {
      let stop = stops.get(group.key);
      if (!stop) {
        stop = el("button", options.stopClass);
        stop.type = "button";
        stop.dataset.group = group.key;
        stop.setAttribute("aria-haspopup", "menu");
        stop.addEventListener("click", () => {
          const now = groups.find((one) => one.key === stop!.dataset.group);
          if (now) options.openFromKey(now);
        });
        stops.set(group.key, stop);
      }
      stop.setAttribute("aria-label", options.groupWords(group) + (group.chosen ? options.chosenWords : ""));
      stop.style.transform = `translate(${Math.round(group.x)}px, ${Math.round(group.y)}px)`;
      return stop;
    });
    // In reading order, the order Tab goes through them (moving the focused one would drop the focus).
    ordered.forEach((stop, index) => {
      if (keys.children[index] !== stop && stop !== document.activeElement) keys.insertBefore(stop, keys.children[index] ?? null);
    });
    if (hadFocus && !keys.contains(document.activeElement)) {
      document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas")?.focus({ preventScroll: true });
    }
  }

  // Arrow keys go round the ring, and up and down the list.
  const roundKeys = (list: () => HTMLButtonElement[]) => (event: KeyboardEvent): void => {
    const all = list();
    const index = all.indexOf(document.activeElement as HTMLButtonElement);
    if (index < 0) return;
    const next = ringStep(index, all.length, event.key);
    if (next === null) return;
    event.preventDefault();
    all[next]!.focus({ preventScroll: true });
  };
  ring.addEventListener("keydown", roundKeys(() => items));
  more.addEventListener("keydown", roundKeys(() => listItems));

  // The keyboard leaving the ring (Tab, Shift+Tab) closes a ring the keyboard opened, unless it goes back
  // to the ring's own group.
  const leaving = (event: FocusEvent): void => {
    const to = event.relatedTarget as Node | null;
    if (!open || open.via !== "key" || !to) return;
    if (ring.contains(to) || more.contains(to)) return;
    if (to instanceof HTMLElement && keys.contains(to) && to.dataset.group === open.key) return;
    if (close()) options.closed();
  };
  ring.addEventListener("focusout", leaving);
  more.addEventListener("focusout", leaving);

  // The pointer away from the ring (and from its marker) for a moment closes a ring the pointer opened.
  document.addEventListener("pointermove", (event) => {
    if (!open || !place || open.via !== "hover") return;
    const inList = !more.hidden && pointIn(event, rect(more));
    if (inList || inKeepZone(event.clientX, event.clientY, place, open.x, open.y)) {
      clearTimeout(graceTimer);
      graceTimer = undefined;
      return;
    }
    graceTimer ??= window.setTimeout(() => {
      graceTimer = undefined;
      if (close()) options.closed();
    }, GRACE_MS);
  }, { passive: true });
  // The mouse wheel over the ring zooms the map, as it does anywhere else on it, and so closes the ring
  // (the "+N more" list scrolls as lists do).
  ring.addEventListener("wheel", (event) => {
    if (!open) return;
    event.preventDefault();
    if (close()) options.closed();
    document.querySelector("#map canvas.maplibregl-canvas")?.dispatchEvent(new WheelEvent("wheel", {
      bubbles: true, cancelable: true, clientX: event.clientX, clientY: event.clientY, screenX: event.screenX,
      screenY: event.screenY, deltaX: event.deltaX, deltaY: event.deltaY, deltaZ: event.deltaZ, deltaMode: event.deltaMode,
      ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey,
    }));
  }, { passive: false });
  // A press anywhere else closes it (not on its own marker: that click keeps it open).
  document.addEventListener("pointerdown", (event) => {
    if (!open) return;
    const target = event.target as Node | null;
    if (target && (ring.contains(target) || more.contains(target) || keys.contains(target))) return;
    if (Math.hypot(event.clientX - open.x, event.clientY - open.y) <= 14) return;
    if (close()) options.closed();
  }, { capture: true });
  window.addEventListener("resize", () => { if (close()) options.closed(); });

  const self = { hide: close, closed: () => options.closed() };
  menus.push(self);

  return {
    show,
    hide: close,
    shut,
    setGroups,
    redraw: () => { if (open) draw(); },
  };
}

function pointIn(event: PointerEvent, box: Rect): boolean {
  return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
}
