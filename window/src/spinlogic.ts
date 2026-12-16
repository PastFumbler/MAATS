// Spin (docs/ARCHITECTURE.md, "Sky and spin"): the globe set turning by a
// fling. Drag the ball and let go while still moving it, and it keeps
// turning that way, slowing smoothly down to its own slow speed, and keeps
// that speed until a click or a zoom stops it. The rules: what counts as a
// fling, how fast it turns and slows, and when it may turn. Pure functions:
// tested without a browser in spinlogic.test.ts.

import { GLOBE_FLAT_FROM_ZOOM } from "./globelogic";

/** At world zoom the slow speed is one turn in this many seconds (four minutes). */
export const TURN_SECONDS = 240;
/** Closer in, the slow speed is never more than this at the middle of the window (CSS pixels a second). */
export const MOST_PIXELS_A_SECOND = 10;
/** At the slow speed a step at most this often (the map is drawn again for each): about 30 a second is smooth there. */
export const STEP_MS = 33;
/** The first frames while it turns are watched: a median frame slower than this stops it (as the wind's rule). */
export const FRAME_BUDGET_MS = 34;
export const WATCH_FRAMES = 90;

/** A fling: the drag's last move no longer than this before the release, and its speed measured over this time. */
export const FLING_WINDOW_MS = 100;
/** ... and the middle of the map moving at least this fast across the window (CSS pixels a second). */
export const FLING_LEAST_PIXELS_A_SECOND = 250;
/** A faster fling starts at this speed (MapLibre's own cap for its glide after a drag). */
export const FLING_MOST_PIXELS_A_SECOND = 1400;
/** The fling's extra speed falls to about a third in this time (an exponential slowing). */
export const FLING_EASE_SECONDS = 1.5;
/** Within this of the slow speed (pixels a second) the fling is over: it goes on at the slow speed, in steps. */
export const FLING_SETTLED_PIXELS_A_SECOND = 0.5;
/**
 * While it turns fast after a fling, News, Hazards and the marker groups choose what shows at most this often
 * (else once a second, as while the camera follows a ship): the side turning into view gets its pins soon.
 */
export const FLUNG_CHOOSE_MS = 250;
/** A fling let go with the map turned less than MapLibre's bearingSnap from north: the turn eases back to north... */
export const NORTH_EASE_SECONDS = 0.1;
/** ... and is north once it is within this (degrees). */
export const NORTH_CLOSE_DEGREES = 0.01;

/**
 * Pixels a degree of longitude at the middle of the window: tileSize x
 * 2^zoom / 360 at any latitude (the ball's radius grows as 1 / cos(latitude)
 * as the parallel shrinks).
 */
export function pixelsPerDegree(zoom: number, tileSize = 512): number {
  return tileSize * 2 ** zoom / 360;
}

/**
 * The slow speed at a zoom, in degrees of longitude a second: one turn in
 * TURN_SECONDS, but never more than MOST_PIXELS_A_SECOND at the middle of the
 * window.
 */
export function spinDegreesPerSecond(zoom: number, tileSize = 512): number {
  return Math.min(360 / TURN_SECONDS, MOST_PIXELS_A_SECOND / pixelsPerDegree(zoom, tileSize));
}

/** The slow speed at a zoom in pixels a second at the middle of the window (10 at most). */
export function spinPixelsPerSecond(zoom: number, tileSize = 512): number {
  return spinDegreesPerSecond(zoom, tileSize) * pixelsPerDegree(zoom, tileSize);
}

/**
 * Which way the ground turns: "east" (to the right, as the earth turns: the
 * middle of the map comes to lie further west) or "west" (to the left).
 */
export type SpinWay = "east" | "west";

/** Degrees from one longitude to the next, the short way (west negative). */
export function longitudeStep(from: number, to: number): number {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

/** The middle of the map after the ground turned so many degrees one way, in -180 to 180. */
export function turnedLongitude(lon: number, way: SpinWay, degrees: number): number {
  const turned = way === "east" ? lon - degrees : lon + degrees;
  return ((((turned + 180) % 360) + 360) % 360) - 180;
}

/** Where the middle of the map was during a drag: when (the input event's time, on performance.now()'s clock) and its longitude. */
export interface DragSample {
  at: number;
  lng: number;
}

/** A fling: its speed at the release (pixels a second at the middle, capped) and which way it turns the ground. */
export interface Fling {
  pixelsPerSecond: number;
  way: SpinWay;
}

/**
 * Whether a drag let go at `releasedAt` was a fling, and how fast and which
 * way. The speed is measured over the drag's moves of the last
 * FLING_WINDOW_MS (never fewer than the last two), up to the release, so a
 * drag held still before it is let go is slower, down to no fling at all.
 * Longitude only: the drag's up and down part is not carried on. Null when
 * the last move is older than FLING_WINDOW_MS or the middle moved slower than
 * FLING_LEAST_PIXELS_A_SECOND across the window.
 */
export function flingOf(samples: readonly DragSample[], releasedAt: number, zoom: number, tileSize = 512): Fling | null {
  if (samples.length < 2) return null;
  if (releasedAt - samples[samples.length - 1]!.at > FLING_WINDOW_MS) return null;
  let first = samples.length - 2;
  while (first > 0 && samples[first - 1]!.at >= releasedAt - FLING_WINDOW_MS) first--;
  let degrees = 0;
  for (let i = first + 1; i < samples.length; i++) degrees += longitudeStep(samples[i - 1]!.lng, samples[i]!.lng);
  const seconds = (releasedAt - samples[first]!.at) / 1000;
  if (!(seconds > 0) || degrees === 0) return null;
  const pixels = Math.abs(degrees) * pixelsPerDegree(zoom, tileSize) / seconds;
  if (!(pixels >= FLING_LEAST_PIXELS_A_SECOND)) return null;
  // The middle moving east (its longitude growing) means the ground moved west, to the left.
  return { pixelsPerSecond: Math.min(FLING_MOST_PIXELS_A_SECOND, pixels), way: degrees > 0 ? "west" : "east" };
}

/**
 * The speed (pixels a second at the middle) `seconds` after a fling let go
 * at `start`: down from `start` to the slow speed `slow`, its extra speed
 * falling as e^(-t / FLING_EASE_SECONDS). Never below `slow`.
 */
export function flingSpeed(start: number, slow: number, seconds: number): number {
  return slow + Math.max(0, start - slow) * Math.exp(-Math.max(0, seconds) / FLING_EASE_SECONDS);
}

/** How far (pixels at the middle) the ground has turned `seconds` after the fling: the sum of flingSpeed over that time. */
export function flingDistance(start: number, slow: number, seconds: number): number {
  const t = Math.max(0, seconds);
  return slow * t + Math.max(0, start - slow) * FLING_EASE_SECONDS * (1 - Math.exp(-t / FLING_EASE_SECONDS));
}

/** The fling has slowed to within FLING_SETTLED_PIXELS_A_SECOND of the slow speed: it goes on at the slow speed. */
export function flingSettled(start: number, slow: number, seconds: number): boolean {
  return flingSpeed(start, slow, seconds) - slow < FLING_SETTLED_PIXELS_A_SECOND;
}

/**
 * Whether the map's turn (bearing, degrees) goes back to north after a fling, as MapLibre does at the end of
 * a drag: not quite north, but within its bearingSnap.
 */
export function snapsNorth(bearing: number, bearingSnap: number): boolean {
  return bearing !== 0 && Math.abs(bearing) < bearingSnap;
}

/** The map's turn `seconds` later, easing back to north (0 once it is within NORTH_CLOSE_DEGREES). */
export function bearingToNorth(bearing: number, seconds: number): number {
  const eased = bearing * Math.exp(-Math.max(0, seconds) / NORTH_EASE_SECONDS);
  return Math.abs(eased) < NORTH_CLOSE_DEGREES ? 0 : eased;
}

/**
 * The time of an input event on performance.now()'s clock (event.timeStamp
 * is on it), as long as it is a sensible one: not in the future and not more
 * than a second old; else `now`.
 */
export function inputTime(timeStamp: number | undefined, now: number): number {
  if (typeof timeStamp !== "number" || !Number.isFinite(timeStamp)) return now;
  return timeStamp > 0 && timeStamp <= now && now - timeStamp < 1000 ? timeStamp : now;
}

/**
 * Held under the pointer: once nothing holds the globe any more (the pointer
 * left the marker, the ring menu closed, the keyboard left the marker), it
 * goes on after this long. A new hold meanwhile cancels it: moving from one
 * marker to the next close by never makes it jerk.
 */
export const HOLD_GRACE_MS = 400;
/**
 * A fling's hand is still moving when it lets go: a marker under the pointer
 * at the release, or one it comes onto within this long after, does not hold
 * the globe (until the pointer leaves it or moves onto another marker).
 */
export const HOLD_AFTER_FLING_MS = 500;

/** What may hold a turning globe still for a while, as they are now. */
export interface HoldFacts {
  /** What the pointer is over that shows a card or opens a ring menu (a key naming it), or null. */
  hoverKey: string | null;
  /** The hover the fling's own hand brought (see HOLD_AFTER_FLING_MS): it holds nothing; or null. */
  ignoredKey: string | null;
  /** The last pointer over the map was a finger: a touch screen has no hover, so a hover holds nothing. */
  touch: boolean;
  /** A ring menu of a group is open. */
  ring: boolean;
  /** The keyboard is on a marker (a group's keyboard stop, or its ring menu). */
  markerFocus: boolean;
}

/** Whether the globe is held still now (it never starts one that is not going: see spinState). */
export function spinHoldWanted(facts: HoldFacts): boolean {
  if (facts.ring || facts.markerFocus) return true;
  if (facts.touch || facts.hoverKey === null) return false;
  return facts.hoverKey !== facts.ignoredKey;
}

/** A hover that begins at `now` came with the fling's own hand (released at `releasedAt`): it holds nothing. */
export function hoverOfFling(now: number, releasedAt: number): boolean {
  return now >= releasedAt && now - releasedAt < HOLD_AFTER_FLING_MS;
}

/** What Spin is doing now, and why it cannot turn when it cannot. */
export type SpinState = "reduced-motion" | "slow" | "flat" | "still" | "hidden" | "held" | "flung" | "turning";

export interface SpinFacts {
  /** Windows asks for less motion (prefers-reduced-motion). */
  reducedMotion: boolean;
  /** The map was drawn too slowly while it turned, earlier in this page's life. */
  slow: boolean;
  /** The map is drawn as the ball, and the zoom is below where it turns flat. */
  globe: boolean; zoom: number;
  /** A fling set it going and nothing has stopped it since. */
  going: boolean;
  /** The window is hidden or minimised. */
  hidden: boolean;
  /** Something the user is looking at holds it still (spinHoldWanted). */
  held: boolean;
  /** Still faster than the slow speed, slowing down after the fling. */
  fast: boolean;
}

/**
 * What Spin does now: the first that holds, in this order. The first three
 * are why a fling cannot start it (and stop it should they come while it
 * turns); "still" is waiting for a fling; "hidden" and "held" are paused
 * (a hold never starts a globe that is not going).
 */
export function spinState(facts: SpinFacts): SpinState {
  if (facts.reducedMotion) return "reduced-motion";
  if (facts.slow) return "slow";
  if (!facts.globe || !(facts.zoom < GLOBE_FLAT_FROM_ZOOM)) return "flat";
  if (!facts.going) return "still";
  if (facts.hidden) return "hidden";
  if (facts.held) return "held";
  return facts.fast ? "flung" : "turning";
}

/** The median of a list of frame gaps is over the budget: the map cannot be turned smoothly here. */
export function tooSlow(gaps: readonly number[]): boolean {
  if (gaps.length < WATCH_FRAMES) return false;
  const sorted = [...gaps].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]! > FRAME_BUDGET_MS;
}
