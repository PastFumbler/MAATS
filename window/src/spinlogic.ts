// Spin (docs/ARCHITECTURE.md, "Sky and spin"): the globe turning slowly by
// itself, eastward as the earth does, while nobody uses the map. The rules:
// how fast, when it may turn, and what the switch says. Pure functions:
// tested without a browser in spinlogic.test.ts.

import { GLOBE_FLAT_FROM_ZOOM } from "./globelogic";

/** At world zoom the globe turns once in this many seconds (four minutes). */
export const TURN_SECONDS = 240;
/** Closer in, never faster than this at the middle of the window (CSS pixels a second): a slow drift at every zoom. */
export const MOST_PIXELS_A_SECOND = 10;
/** The user must have left the map alone this long before it turns (again). */
export const REST_MS = 5000;
/** At most this often a step (the map is drawn again for each): about 30 a second is smooth at these speeds. */
export const STEP_MS = 33;
/** The first frames while it turns are watched: a median frame slower than this stops it (as the wind's rule). */
export const FRAME_BUDGET_MS = 34;
export const WATCH_FRAMES = 90;

/**
 * How fast the globe turns at a zoom, in degrees of longitude a second: one
 * turn in TURN_SECONDS, but never more than MOST_PIXELS_A_SECOND at the
 * middle of the window. (The middle moves along its parallel by
 * tileSize x 2^zoom / 360 pixels a degree, whatever its latitude: the ball's
 * radius grows as 1 / cos(latitude) as the parallel shrinks.)
 */
export function spinDegreesPerSecond(zoom: number, tileSize = 512): number {
  const pixelsPerDegree = tileSize * 2 ** zoom / 360;
  return Math.min(360 / TURN_SECONDS, MOST_PIXELS_A_SECOND / pixelsPerDegree);
}

/**
 * The middle of the map after a step: the earth turns eastward, so the
 * ground moves to the right and the middle comes to lie further west.
 */
export function spunLongitude(lon: number, zoom: number, seconds: number): number {
  const turned = lon - spinDegreesPerSecond(zoom) * seconds;
  return ((((turned + 180) % 360) + 360) % 360) - 180;
}

/** What Spin is doing, and why not turning when it is not. */
export type SpinState =
  | "off" | "reduced-motion" | "slow" | "flat" | "hidden" | "following" | "resting" | "turning";

export interface SpinFacts {
  /** The switch (the setting `globe_spin`). */
  wanted: boolean;
  /** Windows asks for less motion (prefers-reduced-motion). */
  reducedMotion: boolean;
  /** The map was drawn too slowly while it turned, earlier in this page's life. */
  slow: boolean;
  /** The map is drawn as the ball, and the zoom is below where it turns flat. */
  globe: boolean; zoom: number;
  /** The window is hidden or minimised. */
  hidden: boolean;
  /** A ship or plane is selected (the camera follows it, or may fly back to it). */
  selected: boolean;
  /** Milliseconds since the user last touched the map, or since the map last moved by anyone else's doing. */
  quietMs: number;
}

/**
 * Whether the globe turns now, and if not, why: the first reason that holds,
 * in this order. Less motion asked for comes first, so that the switch says
 * so even before it is switched on.
 */
export function spinState(facts: SpinFacts): SpinState {
  if (facts.reducedMotion) return "reduced-motion";
  if (!facts.wanted) return "off";
  if (facts.slow) return "slow";
  if (!facts.globe || !(facts.zoom < GLOBE_FLAT_FROM_ZOOM)) return "flat";
  if (facts.hidden) return "hidden";
  if (facts.selected) return "following";
  if (facts.quietMs < REST_MS) return "resting";
  return "turning";
}

/** The median of a list of frame gaps is over the budget: the map cannot be turned smoothly here. */
export function tooSlow(gaps: readonly number[]): boolean {
  if (gaps.length < WATCH_FRAMES) return false;
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]! > FRAME_BUDGET_MS;
}

/** The line under the switch in Settings, Display: what it does. */
export const SPIN_WORDS = "On the globe: about one turn in four minutes, eastward as the earth turns. It stops "
  + "while you use the map, follow a ship or plane, or the window is hidden, and goes on after a few seconds of rest.";

/** The line beside it saying why it does not turn, when that is not plain to see; "" otherwise. */
export function spinNote(state: SpinState): string {
  switch (state) {
    case "reduced-motion": return "Windows asks for less motion, so the globe stays still.";
    case "slow": return "Stopped: this PC drew the map too slowly while it turned. It tries again when the app is opened again.";
    case "flat": return "It turns only on the globe (the Globe button, G), zoomed out.";
    case "following": return "Paused while a ship or plane is selected.";
    default: return "";
  }
}
