// The right-click menu, the map side (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 7.1): what a
// right-click on the map means, picked exactly as a left click picks (fleet.ts, pickAt), told to the interface as
// data ("menu:open"), which shows the menu (ui/contextmenu.ts). What a left click there would do ("Open its card")
// is kept here under the pick's token, and done when "menu:run" names that token.
//
// - A right-click: MapLibre's map "contextmenu" event, which it holds back after a right-drag that turned the
//   map (so a turn opens no menu).
// - The Menu key and Shift+F10 on the map's canvas: the browser fires the same native "contextmenu" at the element
//   with the keyboard, and MapLibre would pass it on as a map "contextmenu" (once a mousedown on the map has
//   cleared its ignore flag) at the canvas's corner. So no key is listened for here: one native listener on the
//   map's container, in the capture phase (it runs before MapLibre's own on the canvas container inside it), tells
//   a keyboard's event apart and handles it itself, at the tracked thing's place (else the map's middle), and stops
//   it there, so that MapLibre never sees it: one press, one menu. Edge (WebView2 and headless alike) sends a
//   keyboard's "contextmenu" as a PointerEvent with `button` -1 and `buttons` 0 (and, oddly, `pointerType`
//   "mouse"); a right-click's has `button` 2, which is the one sign told apart here. contextmenu.test.mjs, d,
//   checks it.
// - No menu in the Moon's close-up, in the sky or beside the ball (no point of the earth there), on the Moon in
//   front, or on a group marker (whose click opens its ring menu): stage R1 has none for those (KNOWN-ISSUES.md).
// - A hand move of the map (a drag, a turn, the wheel) closes the menu; the camera following a ship does not.

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Countries } from "./countries";
import type { Fleet } from "./fleet";
import { drawnProjection, nearSide, pointOnMap } from "./map";

/** Called once by main.ts, after the fleet, the Moon and the countries exist. */
export function initMenuPick(map: MapLibreMap, fleet: Fleet, countries: Countries): void {
  let token = 0;
  /** What a left click on the thing picked would do, under the token of the menu that offers it. */
  let kept: { token: number; run: () => void } | null = null;
  let moonClose = false;

  bus.on("moon:inspect", ({ on }) => {
    moonClose = on;
    if (on && bus.latest("menu:open")) bus.emit("menu:open", null);
  });
  bus.on("menu:open", (open) => { if (open === null) kept = null; });
  bus.on("menu:run", (asked) => {
    if (kept && asked.token === kept.token) kept.run();
  });

  /** A point of the earth at (x, y), map pixels: null beside the ball or on its far side. */
  const earthAt = (x: number, y: number): { lat: number; lon: number } | null => {
    const spot = pointOnMap(map, x, y);
    if (!spot || (drawnProjection(map) === "globe" && !nearSide(map)(spot.lng, spot.lat))) return null;
    return { lat: spot.lat, lon: spot.lng };
  };

  const open = async (x: number, y: number, byKeyboard: boolean): Promise<void> => {
    const mine = ++token;
    kept = null;
    const close = (): void => { if (bus.latest("menu:open")) bus.emit("menu:open", null); };
    if (moonClose) {
      close();
      return;
    }
    const { target, run } = fleet.pickAt(x, y);
    if (target.kind === "moon" || target.kind === "group" || target.kind === "nothing") {
      close();
      return;
    }
    let at = earthAt(x, y);
    if (target.kind === "fleet") {
      const place = fleet.positionOf(target.id);
      if (place) at = { lat: place[1], lon: place[0] };
    }
    // Bare map in the sky or beside the ball: no point of the earth, no menu.
    if (target.kind === "ground" && (!at || bus.latest("sky:hover"))) {
      close();
      return;
    }
    // The country at the point, as the place bar names it (the shapes asked for once if they are not in yet).
    await countries.ensureShapes();
    if (mine !== token || moonClose) return;
    let country: ReturnType<Countries["factsAt"]> = null;
    if (at) {
      const now = map.project([at.lon, at.lat]);
      country = countries.factsAt(now.x, now.y);
    }
    if (run) kept = { token: mine, run };
    const corner = map.getContainer().getBoundingClientRect();
    bus.emit("menu:open", {
      x: corner.left + x, y: corner.top + y, at, what: target, token: mine, country, lists: countries.hasLists(), byKeyboard,
    });
  };

  map.on("contextmenu", (event) => { void open(event.point.x, event.point.y, false); });

  // The Menu key and Shift+F10 (see the top of this file): handled here, never by MapLibre.
  map.getContainer().addEventListener("contextmenu", (event) => {
    if (event.button === 2 || !map.getCanvasContainer().contains(event.target as Node | null)) return;
    event.preventDefault();
    event.stopPropagation();
    const canvas = map.getCanvas().getBoundingClientRect();
    let x = canvas.width / 2, y = canvas.height / 2;
    const tracked = fleet.selectedId;
    const place = tracked === null ? null : fleet.positionOf(tracked);
    if (place) {
      const there = map.project(place);
      if (there.x >= 0 && there.y >= 0 && there.x <= canvas.width && there.y <= canvas.height) ({ x, y } = there);
    }
    void open(x, y, true);
  }, { capture: true });

  // A hand move of the map closes the menu (the camera's own moves while following do not: they carry no event).
  const byHand = (event: { originalEvent?: unknown }): void => {
    if (event.originalEvent && bus.latest("menu:open")) bus.emit("menu:open", null);
  };
  for (const kind of ["dragstart", "rotatestart", "pitchstart", "zoomstart"] as const) map.on(kind, byHand);
}
