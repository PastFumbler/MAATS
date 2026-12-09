// Panels that open over the map slide in from their own side and slide out
// when they close (docs/ARCHITECTURE.md, "Panels slide in and out"): one
// helper for all of them, in place of `panel.hidden = ...`.
//
// The `hidden` attribute follows the panel's state AT ONCE, both ways, as it
// always did: everything that asks whether a panel is open (the code, the
// tests, screen readers) gets the same answer as before. Only the picture
// lingers while it slides out: the closing panel stays drawn (styles.css,
// [data-slide="out"][hidden]) but is inert and aria-hidden, takes no pointer
// and no keyboard, and is gone (display: none) once the slide ends. Opened
// again meanwhile, it turns round from where it is.
//
// data-slide on the panel says where it is: "in", "open", "out" or "closed"
// (slidelogic.ts); tests wait for it to settle. A slide is done when its
// movement says it is, or (a page drawing no frames) a little past its length
// counted from its first frame, never from when it was asked for: a busy page
// never has it cut short, nor called done while it still moves. When it ends
// it rests as `hidden` says then. With less motion asked for
// (prefers-reduced-motion) nothing moves.

import {
  EASE_IN, EASE_IN_FLAT, EASE_OUT, SLIDE_IN_MS, SLIDE_OUT_MS, SLIDE_REM, SLIDE_SPARE_MS, SLIDE_START_WAIT_MS, slideClip,
  slideOffset, slideRest, slideStep,
} from "../slidelogic";
import type { SlideSide, SlideState } from "../slidelogic";

export interface SlideOptions {
  /** The side it comes in from and goes out to. */
  side: SlideSide;
  /** How far it slides, in rem (SLIDE_REM unless given). */
  rem?: number;
  /** No overshoot as it comes to rest (a panel coming out from under a toolbar). */
  flat?: boolean;
  /**
   * It rests against a toolbar or a strip on its side, and is drawn over them: while it slides, whatever of it
   * stands past its resting edge is cut away, so it comes out from behind that edge, never over the toolbar.
   */
  clip?: boolean;
  /** Called once it has slid out and is gone (not if it was opened again meanwhile): what may be emptied now. */
  closed?: () => void;
}

interface Slide {
  state: SlideState;
  movement: Animation | null;
  timer: number;
  closed: (() => void) | undefined;
  /** While it slides out: its own aria-hidden from before, put back after. */
  ghost: { ariaHidden: string | null } | null;
}

const slides = new WeakMap<HTMLElement, Slide>();
const lessMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

/** Where a panel is now: as its record says, unless something set its `hidden` meanwhile. */
function stateOf(panel: HTMLElement, slide: Slide): SlideState {
  if ((slide.state === "open" || slide.state === "in") && panel.hidden) return "closed";
  if (slide.state === "closed" && !panel.hidden) return "open";
  return slide.state;
}

/** How the panel stands this moment (mid-slide too): its offset and opacity, and its cut if it has one. */
function standing(panel: HTMLElement, options: SlideOptions): Keyframe {
  const style = getComputedStyle(panel);
  const here: Keyframe = { translate: style.translate === "none" ? "0px 0px" : style.translate, opacity: style.opacity };
  if (options.clip) here.clipPath = style.clipPath === "none" ? slideClip(options.side, 0) : style.clipPath;
  return here;
}

/**
 * Calls `end` once the movement is over: when it says it has finished, or a little past its length from its
 * first frame (SLIDE_SPARE_MS), or, should it never start (no frames drawn), SLIDE_START_WAIT_MS after now.
 */
function awaitEnd(slide: Slide, movement: Animation, ms: number, end: () => void): void {
  void movement.finished.then(end, () => { /* turned round: the next movement goes on from here */ });
  slide.timer = window.setTimeout(end, ms + SLIDE_START_WAIT_MS);
  void movement.ready.then(() => {
    if (slide.movement !== movement) return;
    window.clearTimeout(slide.timer);
    slide.timer = window.setTimeout(end, ms + SLIDE_SPARE_MS);
  }, () => { /* turned round */ });
}

/** Whatever movement there was stopped, and the slide-out's picture taken away: the panel is simply as `hidden` says. */
function stop(panel: HTMLElement, slide: Slide): void {
  window.clearTimeout(slide.timer);
  slide.timer = 0;
  slide.movement?.cancel();
  slide.movement = null;
  if (slide.ghost) {
    panel.style.removeProperty("--slide-display");
    panel.inert = false;
    if (slide.ghost.ariaHidden === null) panel.removeAttribute("aria-hidden");
    else panel.setAttribute("aria-hidden", slide.ghost.ariaHidden);
    slide.ghost = null;
  }
}

function settle(panel: HTMLElement, slide: Slide, state: SlideState): void {
  slide.state = state;
  panel.dataset.slide = state;
}

/**
 * Opens (true) or closes (false) a panel, sliding. `hidden` follows at once; asking for what it already is
 * (or is on its way to) changes nothing, so a render may call this every time.
 */
export function slidePanel(panel: HTMLElement, open: boolean, options: SlideOptions): void {
  let slide = slides.get(panel);
  if (!slide) {
    slide = { state: panel.hidden ? "closed" : "open", movement: null, timer: 0, closed: undefined, ghost: null };
    slides.set(panel, slide);
  }
  const from = stateOf(panel, slide);
  const step = slideStep(from, open, lessMotion.matches);
  if (step.state === from) {
    // Already so, or on its way.
    if (from === "open" || from === "closed") {
      panel.hidden = from === "closed";
      settle(panel, slide, from);
    }
    if (from === "out") slide.closed = options.closed;
    return;
  }
  if (step.move === null) {
    // Less motion: there, or gone, at once.
    stop(panel, slide);
    panel.hidden = step.state === "closed";
    settle(panel, slide, step.state);
    if (step.state === "closed") options.closed?.();
    return;
  }
  const px = (options.rem ?? SLIDE_REM) * parseFloat(getComputedStyle(document.documentElement).fontSize);
  const aside: Keyframe = { translate: slideOffset(options.side, px), opacity: "0" };
  if (options.clip) aside.clipPath = slideClip(options.side, px);
  // Where it rests, as far as the cut goes (its offset and opacity are its own values: no keyframe for them).
  const rest: Keyframe[] = options.clip ? [{ clipPath: slideClip(options.side, 0) }] : [];
  // Turned round mid-way: from where it is now.
  const here = from === "in" || from === "out" ? standing(panel, options) : null;
  if (step.move === "in") {
    stop(panel, slide);
    slide.closed = undefined;
    panel.hidden = false;
    settle(panel, slide, "in");
    // From its side (or where it was turned round) to where it rests.
    const movement = panel.animate([{ ...(here ?? aside), offset: 0 }, ...rest.map((frame) => ({ ...frame, offset: 1 }))],
      { duration: SLIDE_IN_MS, easing: options.flat ? EASE_IN_FLAT : EASE_IN });
    slide.movement = movement;
    const end = (): void => {
      if (slide.movement !== movement) return;
      window.clearTimeout(slide.timer);
      slide.timer = 0;
      slide.movement = null;
      // Hidden meanwhile by something else: it rests closed, and stops moving.
      const state = slideRest(panel.hidden !== false);
      if (state === "closed") movement.cancel();
      settle(panel, slide, state);
    };
    awaitEnd(slide, movement, SLIDE_IN_MS, end);
    return;
  }
  // Out: closed from now on (hidden, inert, aria-hidden, no pointer), only its picture slides away.
  const display = getComputedStyle(panel).display;
  stop(panel, slide);
  slide.closed = options.closed;
  slide.ghost = { ariaHidden: panel.getAttribute("aria-hidden") };
  panel.style.setProperty("--slide-display", display === "none" ? "block" : display);
  panel.setAttribute("aria-hidden", "true");
  panel.inert = true;
  panel.hidden = true;
  // The keyboard leaves it, as it would leave a hidden panel; only after the caller is done, so that the
  // caller still finds it where it was (to send it back where the panel was asked for).
  queueMicrotask(() => {
    if (panel.hidden && panel.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  });
  settle(panel, slide, "out");
  const movement = panel.animate(here ? [here, aside] : [...rest.map((frame) => ({ ...frame, offset: 0 })), { ...aside, offset: 1 }],
    { duration: SLIDE_OUT_MS, easing: EASE_OUT, fill: "forwards" });
  slide.movement = movement;
  const end = (): void => {
    if (slide.movement !== movement) return;
    const then = slide.closed;
    slide.closed = undefined;
    stop(panel, slide);
    // Shown again meanwhile by something else: it rests open, and is not emptied.
    const state = slideRest(panel.hidden !== false);
    settle(panel, slide, state);
    if (state === "closed") then?.();
  };
  awaitEnd(slide, movement, SLIDE_OUT_MS, end);
}

/** Whether a panel is sliding (in or out) right now. */
export function sliding(panel: HTMLElement): boolean {
  const state = panel.dataset.slide;
  return state === "in" || state === "out";
}
