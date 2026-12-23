// The map's own buttons and its scale, at the bottom right of the map (docs/ARCHITECTURE.md, "The new look, stage
// R1"; DESIGN.md 5.1, the Map controls slot): Zoom in, Zoom out and North up in a column, the scale bar to their
// left. The map side: it moves the map (through the fleet, so that zooming while tracking keeps following).
//
// - Zoom in and Zoom out: one zoom step in a quarter of a second (at once for those who asked for less motion).
//   At the map's limits the button is greyed (aria-disabled, so the keyboard still reaches it) and its tip says
//   why: never the colour alone.
// - North up: turns and tilts the map back (bearing and pitch 0), only while it is turned or tilted; greyed with
//   its reason otherwise. Its needle turns with the map. "map:turned" tells whether it is turned.
// - The scale: the longest round distance that fits in 120 px (times the scale), in Settings' units
//   (scalebarlogic.ts), measured along the map's middle row, at most once a frame while the map moves. Hidden
//   where there is no ground to measure (the middle row off the ball); the stylesheet hides all of it in the
//   Moon's close-up.

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Fleet } from "./fleet";
import { drawnProjection, nearSide, pointOnMap } from "./map";
import { greatCircleKm } from "./placelogic";
import { mapScale } from "./scale";
import { scaleBar } from "./scalebarlogic";
import { setTip } from "./ui/tooltip";

/** The zoom's ease: a quarter of a second (0 with less motion). */
const ZOOM_MS = 250;
/** The longest the scale bar may be, in pixels at the 13 px unit (DESIGN.md 5.1: 120 x 20). */
const SCALE_MOST = 120;
/** The scale is measured between two points this far apart (pixels) on the map's middle row. */
const MEASURE_PX = 100;
/** A turn or a tilt this small is none (degrees). */
const TURNED_FROM = 0.05;

const TIPS = {
  zoomIn: "Zoom in. Also: double-click, or the wheel",
  zoomInAtMost: "Zoomed in as far as the map goes",
  zoomOut: "Zoom out. Also: Shift and double-click",
  zoomOutAtMost: "Zoomed out as far as it goes",
  north: "North up. To turn the map, drag with the right button",
  northAlready: "North is up already. To turn the map, drag with the right button",
} as const;

/** The button greyed or not, with the tip that says why: aria-disabled, so it stays in the keyboard's way. */
function greyed(button: HTMLElement, grey: boolean, tip: string): void {
  if (grey) button.setAttribute("aria-disabled", "true");
  else button.removeAttribute("aria-disabled");
  if (button.dataset.tip !== tip) setTip(button, tip);
}

/** Called once by main.ts, after the fleet exists. */
export function initMapControls(map: MapLibreMap, fleet: Fleet): void {
  const zoomIn = document.getElementById("zoom-in");
  const zoomOut = document.getElementById("zoom-out");
  const north = document.getElementById("north-up");
  const needle = document.getElementById("north-up-needle")?.closest("svg") ?? null;
  const scale = document.getElementById("scale");
  const bar = document.getElementById("scale-bar");
  const words = document.getElementById("scale-words");
  if (!zoomIn || !zoomOut || !north || !scale || !bar || !words) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  let turned: boolean | null = null;
  let frame = 0;

  const isTurned = (): boolean => Math.abs(map.getBearing()) > TURNED_FROM || map.getPitch() > TURNED_FROM;
  const zoomBy = (step: number): void => {
    const zoom = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), map.getZoom() + step));
    if (Math.abs(zoom - map.getZoom()) < 1e-6) return;
    fleet.ease({ zoom, duration: calm.matches ? 0 : ZOOM_MS });
  };

  /** The scale bar from the map's middle row; hidden where the row is off the ball. */
  const measure = (): void => {
    const { clientWidth: width, clientHeight: height } = map.getContainer();
    const y = height / 2;
    const a = pointOnMap(map, width / 2 - MEASURE_PX / 2, y);
    const b = pointOnMap(map, width / 2 + MEASURE_PX / 2, y);
    const globe = drawnProjection(map) === "globe";
    const seen = (spot: { lng: number; lat: number } | null): spot is { lng: number; lat: number } =>
      spot !== null && (!globe || nearSide(map)(spot.lng, spot.lat));
    const units = bus.latest("state")?.settings.units ?? "metric";
    const shown = seen(a) && seen(b)
      ? scaleBar((greatCircleKm([a.lng, a.lat], [b.lng, b.lat]) * 1000) / MEASURE_PX, SCALE_MOST * mapScale(), units)
      : { px: 0, words: "" };
    scale.dataset.off = String(shown.px === 0);
    if (shown.px === 0) return;
    bar.style.width = `${shown.px.toFixed(1)}px`;
    if (words.textContent !== shown.words) words.textContent = shown.words;
  };

  /** Everything the buttons say, and the needle, as the map stands now. */
  const update = (): void => {
    frame = 0;
    const zoom = map.getZoom();
    greyed(zoomIn, zoom >= map.getMaxZoom() - 1e-6, zoom >= map.getMaxZoom() - 1e-6 ? TIPS.zoomInAtMost : TIPS.zoomIn);
    greyed(zoomOut, zoom <= map.getMinZoom() + 1e-6, zoom <= map.getMinZoom() + 1e-6 ? TIPS.zoomOutAtMost : TIPS.zoomOut);
    if (needle) needle.style.transform = `rotate(${(-map.getBearing()).toFixed(1)}deg)`;
    measure();
  };
  const soon = (): void => { frame ||= requestAnimationFrame(update); };
  /** "map:turned", only when it changes; North up greyed with its reason while it is not. */
  const tellTurned = (): void => {
    const now = isTurned();
    greyed(north, !now, now ? TIPS.north : TIPS.northAlready);
    if (now === turned) return;
    turned = now;
    bus.emit("map:turned", now);
  };

  zoomIn.addEventListener("click", () => { if (zoomIn.getAttribute("aria-disabled") !== "true") zoomBy(1); });
  zoomOut.addEventListener("click", () => { if (zoomOut.getAttribute("aria-disabled") !== "true") zoomBy(-1); });
  north.addEventListener("click", () => {
    if (!isTurned()) return;
    fleet.ease({ bearing: 0, pitch: 0, duration: calm.matches ? 0 : ZOOM_MS * 2 });
  });
  map.on("move", soon);
  map.on("resize", soon);
  // The needle turns as the map turns, every frame of it.
  map.on("rotate", () => { if (needle) needle.style.transform = `rotate(${(-map.getBearing()).toFixed(1)}deg)`; });
  for (const event of ["rotateend", "pitchend", "moveend"] as const) map.on(event, tellTurned);
  // Settings' units changed: the scale's words again.
  bus.on("state", soon);
  update();
  tellTurned();
}
