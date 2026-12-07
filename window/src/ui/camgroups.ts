// The ring menu of a camera group (docs/ARCHITECTURE.md, "Cameras close
// together: groups"). Where cameras lie too close on the map to be pointed at
// one by one, the map side draws one group marker and says so here
// ("camera:group"): a small ring of round buttons opens round it, one per
// camera (one per mast where several views share one), with its name beside
// it. Up to eight stand in the ring; with more, seven and "+N more", which
// opens a short list. Picking one shows that camera, exactly as a click on a
// single camera does ("camera:select").
//
// It stays small, inside the map and off whatever stands over it (a half or a
// quarter ring at the edges, a short column beside the marker where no ring
// fits, moved with a line to its marker only where nothing fits as it is). It
// opens when the pointer rests on the group for a moment, and closes on Esc,
// when the pointer has left the marker, the buttons and the way between them
// for a moment, on a press elsewhere, on the mouse wheel (which zooms the map
// as anywhere else), when the map moves (the map side says so) and when a
// camera is picked. For the keyboard, every group in view has an unseen stop over its
// marker, right after the map in Tab order: Enter opens the ring there.

import { api } from "../api";
import { bus } from "../bus";
import type { Events } from "../bus";
import {
  CLEARANCE, entryWords, groupWords, inKeepZone, keyStops, placeRing, ringArea, ringLabels, ringSplit, ringStep,
} from "../camgrouplogic";
import type { CameraGroupView, Rect, RingEntry, RingPlace } from "../camgrouplogic";
import { cameraColour, playsLive } from "../camlogic";
import type { CameraMode } from "../protocol";
import { byId, el, icon, watch } from "./kit";

/** The pointer may be outside the ring this long before it closes: time to travel to a button. */
const GRACE_MS = 300;
/** Names asked for at once, at most (most markers carry their name; these are the others). */
const NAMES_ASKED_AT_MOST = 24;
const NAMES_KEPT = 2000;
/** A name in the "+N more" list may be this long before it is shortened. */
const LIST_NAME_LETTERS = 32;
/** Whatever stands over (or beside) the map, which the ring must not lie on or under. */
const OVER_THE_MAP = [
  "#alerts", "#dock-handle", "#map-center", "#area-news", "#source-notes", "#ship-filter-note", "#plane-filter-note", "#ship-filter",
  "#market-card",
  "#market-chart", "#settings-panel", "#credits-panel", "#camera-sources", "#details",
];

const GLYPH_OF: Record<CameraMode, string> = { image: "cam-picture", hls: "cam-video", youtube: "cam-video", link: "cam-link" };

type Open = NonNullable<Events["camera:group"]>;

let shut: (fromEscape: boolean) => boolean = () => false;

/** Esc: closes the ring menu if it is open (the keyboard goes back to the group's stop). True if it was. */
export function closeCameraRing(): boolean {
  return shut(true);
}

export function initCameraGroups(): void {
  const keys = byId("camera-group-keys");
  const ring = byId("camera-ring");
  const line = byId("camera-ring-line");
  const more = byId("camera-ring-more");
  const moreList = byId("camera-ring-more-list");
  const mapBox = byId("map");

  const names = new Map<string, string>();
  const stops = new Map<string, HTMLButtonElement>();
  let open: Open | null = null;
  let place: RingPlace | null = null;
  let items: HTMLButtonElement[] = [];
  let listItems: HTMLButtonElement[] = [];
  let graceTimer: number | undefined;
  let groups: CameraGroupView[] = [];

  const rect = (node: Element): Rect => {
    const box = node.getBoundingClientRect();
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  };

  const nameOf = (entry: RingEntry): string | null => names.get(entry.id) || entry.name || null;

  /** A round button with the camera's glyph in the colour of its kind (crimson for one that plays live here). */
  function button(entry: RingEntry, label: string, chosen: boolean, className: string): HTMLButtonElement {
    const item = el("button", className);
    item.type = "button";
    item.setAttribute("role", "menuitem");
    item.dataset.camera = entry.id;
    const named = { ...entry, name: nameOf(entry) };
    item.setAttribute("aria-label", entryWords(named));
    item.dataset.tip = entryWords(named);
    const disc = el("span", "ring-disc");
    const glyph = icon(GLYPH_OF[entry.mode] ?? "cam-link");
    const colour = cameraColour(entry.kind, entry.mode);
    disc.style.color = `rgb(${colour.join(" ")})`;
    if (playsLive(entry.mode)) item.dataset.live = "true";
    disc.append(glyph);
    if (entry.count > 1) disc.append(el("span", "ring-views", String(entry.count)));
    item.append(disc, el("span", "ring-label", label));
    if (chosen) item.setAttribute("aria-current", "true");
    item.addEventListener("click", () => pick(entry.id));
    return item;
  }

  function pick(id: string): void {
    const hadKeyboard = ring.contains(document.activeElement) || more.contains(document.activeElement);
    const key = open?.key ?? null;
    if (close()) bus.emit("camera:group", null);
    if (hadKeyboard && key) focusStop(key);
    bus.emit("camera:select", { id });
  }

  /** The keyboard back to a group's stop (or to the map, where the stop is gone). */
  function focusStop(key: string): void {
    const stop = stops.get(key);
    (stop ?? document.querySelector<HTMLElement>("#map canvas.maplibregl-canvas"))?.focus({ preventScroll: true });
  }

  const chosenId = (): string | null => bus.latest("camera:select")?.id ?? null;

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
    const { ring: inRing, more: inList } = ringSplit(group.cameras.length);
    const shown = group.cameras.slice(0, inRing);
    const labels = ringLabels(shown.map((entry) => ({ name: nameOf(entry), kind: entry.kind })));
    const chosen = chosenId();
    items = shown.map((entry, index) => button(entry, labels[index]!, entry.id === chosen, "ring-item"));
    if (inList > 0) {
      const extra = el("button", "ring-item ring-more");
      extra.type = "button";
      extra.setAttribute("role", "menuitem");
      extra.setAttribute("aria-haspopup", "menu");
      extra.setAttribute("aria-expanded", "false");
      extra.setAttribute("aria-label", `${inList} more cameras here`);
      extra.dataset.tip = `${inList} more cameras here`;
      const disc = el("span", "ring-disc", `+${inList}`);
      extra.append(disc, el("span", "ring-label", "more"));
      // Among the rest is the camera on show: the button says so.
      if (chosen && group.cameras.slice(inRing).some((entry) => entry.id === chosen)) extra.setAttribute("aria-current", "true");
      extra.addEventListener("click", () => toggleList(extra));
      items.push(extra);
    }
    ring.setAttribute("aria-label", groupWords(group.count));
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
    const rest = open.cameras.slice(ringSplit(open.cameras.length).ring);
    const chosen = chosenId();
    const labels = ringLabels(rest.map((entry) => ({ name: nameOf(entry), kind: entry.kind })), LIST_NAME_LETTERS);
    listItems = rest.map((entry, index) => button(entry, labels[index]!, entry.id === chosen, "ring-row"));
    moreList.replaceChildren(...listItems.map((item) => {
      const row = el("li");
      row.setAttribute("role", "none");
      row.append(item);
      return row;
    }));
    more.setAttribute("aria-label", `${rest.length} more cameras here`);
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
    const options = [...sides, { left: bx - width / 2, top: box.bottom + 8 }, { left: bx - width / 2, top: box.top - 8 - height },
      ...nextTo];
    const marker: Rect = { left: open.x - 16, top: open.y - 16, right: open.x + 16, bottom: open.y + 16 };
    const keepOff = [marker, ...over.map((thing) => ({
      left: thing.left - CLEARANCE, top: thing.top - CLEARANCE, right: thing.right + CLEARANCE, bottom: thing.bottom + CLEARANCE,
    }))];
    const nudged = (option: { left: number; top: number }) => ({
      left: Math.max(free.left, Math.min(option.left, free.right - width)),
      top: Math.max(free.top, Math.min(option.top, free.bottom - height)),
    });
    const fits = (option: { left: number; top: number }): boolean => {
      // A little up or down to stay inside is fine; sideways it would cover the ring.
      const kept = nudged(option);
      if (Math.abs(kept.left - option.left) > 0.5 || kept.top + height > free.bottom + 0.5) return false;
      const list = { left: kept.left, top: kept.top, right: kept.left + width, bottom: kept.top + height };
      return !keepOff.some((thing) => thing.left < list.right && list.left < thing.right && thing.top < list.bottom && list.top < thing.bottom);
    };
    const { left, top } = nudged(options.find(fits) ?? options[0]!);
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
  function askNames(entries: readonly RingEntry[]): void {
    const missing = entries.filter((entry) => !nameOf(entry) && !names.has(entry.id)).slice(0, NAMES_ASKED_AT_MOST);
    if (missing.length === 0) return;
    const key = open?.key;
    void Promise.allSettled(missing.map((entry) => api.getCamera(entry.id).then((detail) => {
      if (names.size >= NAMES_KEPT) names.clear();
      names.set(entry.id, detail.name ?? "");
    }))).then(() => {
      if (!open || open.key !== key) return;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.camera : undefined;
      const listOpen = !more.hidden;
      draw();
      if (listOpen) {
        const extra = ring.querySelector<HTMLButtonElement>(".ring-more");
        if (extra) toggleList(extra);
      }
      if (focused) document.querySelector<HTMLElement>(`#camera-ring [data-camera="${CSS.escape(focused)}"], #camera-ring-more [data-camera="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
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
    hideList();
    open = next;
    clearTimeout(graceTimer);
    graceTimer = undefined;
    draw();
    askNames(next.cameras.slice(0, ringSplit(next.cameras.length).ring));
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

  shut = (fromEscape) => {
    const key = open?.key ?? null;
    const hadKeyboard = ring.contains(document.activeElement) || more.contains(document.activeElement);
    if (!more.hidden && fromEscape && more.contains(document.activeElement)) {
      // One step back at a time: the list first, back to its button.
      hideList();
      ring.querySelector<HTMLElement>(".ring-more")?.focus({ preventScroll: true });
      return true;
    }
    if (!close()) return false;
    bus.emit("camera:group", null);
    if (hadKeyboard && key) focusStop(key);
    return true;
  };

  // What the map side says.
  watch("camera:group", (next) => {
    if (next) show(next);
    else close();
  });

  // The keyboard stops: one unseen button over each group in view, while the map rests.
  watch("camera:groups", ({ groups: told }) => {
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
        stop = el("button", "camera-group-key");
        stop.type = "button";
        stop.dataset.group = group.key;
        stop.setAttribute("aria-haspopup", "menu");
        stop.addEventListener("click", () => {
          const now = groups.find((one) => one.key === stop!.dataset.group);
          if (now) bus.emit("camera:group", { ...now, via: "key" });
        });
        stops.set(group.key, stop);
      }
      stop.setAttribute("aria-label", groupWords(group.count) + (group.chosen ? ", the camera on show among them" : ""));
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
  });

  // The camera on show changed: the ring marks it (and the group may close: a camera was picked elsewhere).
  bus.on("camera:select", () => {
    if (open) draw();
  });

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
    if (close()) bus.emit("camera:group", null);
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
      if (close()) bus.emit("camera:group", null);
    }, GRACE_MS);
  }, { passive: true });
  // The mouse wheel over the ring zooms the map, as it does anywhere else on it, and so closes the ring
  // (the "+N more" list scrolls as lists do).
  ring.addEventListener("wheel", (event) => {
    if (!open) return;
    event.preventDefault();
    if (close()) bus.emit("camera:group", null);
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
    if (close()) bus.emit("camera:group", null);
  }, { capture: true });
  window.addEventListener("resize", () => { if (close()) bus.emit("camera:group", null); });
}

function pointIn(event: PointerEvent, box: Rect): boolean {
  return event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
}
