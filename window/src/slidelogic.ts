// The panels' slide in and out (docs/ARCHITECTURE.md, "Panels slide in and
// out"): the steps of a panel between closed and open, and the shape of the
// movement. Plain reckoning, no page: tested by slidelogic.test.ts; ui/slide.ts
// puts it on the page.
//
// A panel opens by sliding in a little from its own side while it fades in,
// crisp, with the slightest overshoot; it closes by sliding back out the same
// way, quicker. Only `translate` and `opacity` move (the compositor's own work:
// nothing is laid out again while it moves). With less motion asked for
// (prefers-reduced-motion) nothing moves: the panel is there, or gone, at once.

/** Where a panel is: shut, sliding in, open, or sliding out. */
export type SlideState = "closed" | "in" | "open" | "out";
/** The side a panel slides in from (and out to). */
export type SlideSide = "left" | "right" | "top" | "bottom";

/** How long a panel takes to slide in, and out (milliseconds). */
export const SLIDE_IN_MS = 240;
export const SLIDE_OUT_MS = 190;
/** How far a panel slides (rem), unless it says otherwise. */
export const SLIDE_REM = 2.5;
/** In: fast, then settling, the slightest overshoot (a few hundredths of the distance) before it rests. */
export const EASE_IN = "cubic-bezier(0.18, 0.9, 0.32, 1.08)";
/** In, for a panel that comes from under a toolbar: no overshoot (it would open a gap at its edge). */
export const EASE_IN_FLAT = "cubic-bezier(0.16, 1, 0.3, 1)";
/** Out: it leaves quickly, gathering speed. */
export const EASE_OUT = "cubic-bezier(0.4, 0, 0.9, 0.6)";
/**
 * A movement's end is waited for (as well as its own "finished") this long past its length, counted from
 * when it really starts moving (its first frame), so that a busy page never has it cut short or called done
 * while it still moves...
 */
export const SLIDE_SPARE_MS = 150;
/**
 * ...and, should it never start (a window hidden or minimised draws no frames), it is called done this long
 * after it was asked for all the same: the panel always comes to rest.
 */
export const SLIDE_START_WAIT_MS = 1500;
/** How far a clipped panel's shadow may reach on its other three sides (rem): only its own side is cut. */
export const CLIP_SHADOW_REM = 4;

/** What a request does: the next state, and which movement starts (none at all with less motion). */
export interface SlideStep {
  state: SlideState;
  move: "in" | "out" | null;
}

/**
 * A panel asked to be open (true) or closed (false), from where it is. Asking for what it already is, or is
 * already on its way to, changes nothing; asking the other way while it moves turns it round from where it is.
 */
export function slideStep(now: SlideState, open: boolean, reduced: boolean): SlideStep {
  if (open) {
    if (now === "open" || now === "in") return { state: now, move: null };
    return reduced ? { state: "open", move: null } : { state: "in", move: "in" };
  }
  if (now === "closed" || now === "out") return { state: now, move: null };
  return reduced ? { state: "closed", move: null } : { state: "out", move: "out" };
}

/** A movement came to its end: a panel sliding in is open, one sliding out is closed. */
export function slideEnded(now: SlideState): SlideState {
  if (now === "in") return "open";
  if (now === "out") return "closed";
  return now;
}

/** Where a slide comes to rest: as the panel's `hidden` says when it ends (whatever else set it meanwhile). */
export function slideRest(hidden: boolean): SlideState {
  return hidden ? "closed" : "open";
}

/**
 * The cut (its `clip-path`) of a panel that rests against a toolbar or a strip, `px` pixels out of place toward
 * its side: whatever of it stands past its resting edge is cut away, so it seems to come out from behind that
 * edge rather than over the toolbar. 0 at rest. Its shadow is left on its other sides (CLIP_SHADOW_REM).
 */
export function slideClip(side: SlideSide, px: number): string {
  const d = `${Math.round(px * 100) / 100}px`;
  const free = `-${CLIP_SHADOW_REM}rem`;
  if (side === "left") return `inset(${free} ${free} ${free} ${d})`;
  if (side === "right") return `inset(${free} ${d} ${free} ${free})`;
  if (side === "top") return `inset(${d} ${free} ${free} ${free})`;
  return `inset(${free} ${free} ${d} ${free})`;
}

/** The panel's offset when it is out of place (its `translate`), `px` pixels toward its side. */
export function slideOffset(side: SlideSide, px: number): string {
  const d = Math.round(px * 100) / 100;
  if (side === "left") return `${-d}px 0px`;
  if (side === "right") return `${d}px 0px`;
  if (side === "top") return `0px ${-d}px`;
  return `0px ${d}px`;
}
