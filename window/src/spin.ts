// Spin (docs/ARCHITECTURE.md, "Sky and spin"): a fling sets the globe
// turning. On the ball, drag the map and let go while still moving it (the
// last move at most FLING_WINDOW_MS before the release, the middle of the map
// moving at least FLING_LEAST_PIXELS_A_SECOND across the window): the globe
// goes on turning the way of the fling's left-right part (the latitude stays
// where the drag left it), from the speed it was let go at (at most
// FLING_MOST_PIXELS_A_SECOND), slowing smoothly down to the slow speed
// (spinDegreesPerSecond) and turning on at that speed that way. A drag let go
// slowly leaves it still, and MapLibre's own small glide comes as usual; after
// a fling that glide is ended before its first frame, so the two never fight.
// There is no switch (the owner asked for this on 9 December 2026).
//
// A fling is timed by its input events (the pointer's moves and its release),
// not by the frames MapLibre tells of them in: a frame drawn late (tiles
// coming in) does not lose it. Let go a little off north (within MapLibre's
// bearingSnap), the map eases back to north as it would after a drag.
//
// It stops, and stays still until the next fling: a pointer pressed on the
// map (a click, the start of a drag), the wheel, any move of the map that is
// not its own (a zoom, the arrow or + - keys, a flight to a news item, the
// camera following a ship), a ship or plane selected, the Moon's close-up
// opened, the flat map, or less motion asked for. A move that leaves the camera where Spin put it (the map
// resized: the window resized or maximised, a side panel opened) is no move.
// The pointer only moved over the map, or a key that moves nothing, leaves it
// turning. It is paused, not stopped, while the window is hidden or minimised
// (the engine's "window:minimised"), and goes on at the slow speed once the
// window is seen or used again. Should the map be drawn too slowly while it
// turns at the slow speed (the wind's rule: the median of the first 90 frames
// over 34 ms; the fast start, when tiles come in quickly, is not watched), it
// stops and no fling starts it for this page's life.
//
// Held under the pointer (the owner asked for this on 16 December 2026):
// while it turns, the mouse over a marker that shows a card (a ship, a plane,
// a camera, a news pin, a race, a hazard, a port or an airport, a satellite
// layer's mark, a World today marker, the Moon or the Sun) or over a group's
// marker holds the globe still, so the card can be read; so does a group's
// ring menu while it is open, and the keyboard on a group's stop or in its
// ring menu. Once nothing holds it any more it goes on after HOLD_GRACE_MS
// (a new hold meanwhile cancels that: moving between markers close together
// never jerks it), at the slow speed, the same way. A hold is a pause, as
// "hidden" is: it never starts a globe that is still, and a press or the
// wheel stops it as ever (nothing goes on after a drag). A touch screen has
// no hover: a finger's leaves it turning. The fling's own hand is still
// moving when it lets go: a marker under the pointer then, or one it comes
// onto within HOLD_AFTER_FLING_MS, holds nothing until the pointer leaves it.
// The pointer leaving the map lets go of every hover, and so does Settings
// opening (its dim comes between the pointer and the map). A marker that
// turns in under a mouse resting on the map holds it too: while it turns,
// the map is told of the resting mouse again every RECHECK_MS (deck.gl looks
// for what is under the pointer only when it moves). The mouse that let go
// of a fling is not watched so until it moves again.
//
// Still, it costs nothing but a few passive listeners: no timer, no frame.

import type { Map as MapLibreMap, MapLibreEvent } from "maplibre-gl";

import { bus } from "./bus";
import { drawnProjection } from "./map";
import {
  bearingToNorth, flingDistance, flingOf, flingSettled, flingSpeed, HOLD_GRACE_MS, hoverOfFling, inputTime,
  pixelsPerDegree, snapsNorth, spinHoldWanted, spinPixelsPerSecond, spinState, STEP_MS, tooSlow, turnedLongitude,
  WATCH_FRAMES,
} from "./spinlogic";
import type { DragSample, HoldFacts, SpinState, SpinWay } from "./spinlogic";

/** The drag's last moves kept to measure a fling by (a move a frame: more than FLING_WINDOW_MS of them). */
const KEEP_SAMPLES = 16;
/** MapLibre's own bearingSnap (its default), should the map not say. */
const BEARING_SNAP = 7;
/** The keyboard on one of these is on a marker: a group's keyboard stop, or its ring menu (ui/ringmenu.ts). */
const MARKER_FOCUS = ".marker-group-key, .camera-group-key, #marker-ring, #camera-ring, #marker-ring-more, #camera-ring-more";
/** How often, while it turns, the map is told again of a mouse resting on it (a marker may have turned in under it). */
const RECHECK_MS = 150;

let turningNow = false;
let fastNow = false;

/** True while the globe turns by itself: the map's moves are Spin's, not the user's (infra.ts places its names less often). */
export function spinning(): boolean {
  return turningNow;
}

/**
 * True while it turns faster than the slow speed, just after a fling: News, Hazards and the marker groups choose
 * more often (FLUNG_CHOOSE_MS), and the wind does not judge its frames (tiles come in quickly then).
 */
export function spinningFast(): boolean {
  return fastNow;
}

/** An event of MapLibre's with the input event behind it (a drag's). */
interface InputEvent {
  originalEvent?: { timeStamp?: number } | null;
}

/** Where the camera is: Spin's own moves leave it as Spin put it. */
interface Camera {
  lng: number;
  lat: number;
  zoom: number;
  bearing: number;
  pitch: number;
}

/** What Spin does, for the tests and the console (window.__maats.spin()). */
export interface SpinProbe {
  state: SpinState;
  /** How fast it turns now: pixels a second at the middle of the window (0 when it does not turn). */
  speed: number;
  /** Which way the ground turns while it is going ("east": to the right, as the earth turns), else null. */
  way: SpinWay | null;
  /** Steps taken since the page opened (each moves the map a little). */
  steps: number;
  /** Flings that set it going since the page opened. */
  flings: number;
  reducedMotion: boolean;
  slow: boolean;
  /** Listening to the map and the page (always: there is no switch). */
  listening: boolean;
  /** Held still under the pointer (state "held", or "hidden" with a hold as well). */
  held: boolean;
  /** What would hold it now: a marker under the mouse (not the fling's own), a ring menu open, the keyboard on a marker. */
  holds: { hover: boolean; ring: boolean; focus: boolean };
}

export class Spin {
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private state: SpinState = "still";
  private slow = false;
  private minimised = false;
  /** A fling set it going, and nothing has stopped it since. */
  private going = false;
  private way: SpinWay = "east";
  /** The fling's speed at the release (pixels a second at the middle); 0 once it has slowed to the slow speed. */
  private flungAt = 0;
  /** Seconds of the fling's slowing gone by: its own clock, which does not run on while a frame is late. */
  private flungFor = 0;
  private speedNow = 0;
  private frame = 0;
  private lastFrameAt = 0;
  private lastStepAt = 0;
  private readonly gaps: number[] = [];
  private ours = false;
  private steps = 0;
  private flings = 0;
  private samples: DragSample[] = [];
  private said: SpinState | null = null;
  /** The camera as Spin last left it (at the fling, after each step): a move that leaves it there is no move. */
  private camera: Camera | null = null;
  /** Easing back to north, after a fling let go a little off it. */
  private northing = false;
  /** Held still under the pointer (see the top of this file). */
  private held = false;
  /** Going on after the grace, once nothing holds it. */
  private holdTimer = 0;
  /** What each source of a hover card says the pointer is over now (a key naming it), or null. */
  private readonly hovers = new Map<string, string | null>();
  private markerRing = false;
  private cameraRing = false;
  /** The last pointer over the map was a finger (a touch screen has no hover). */
  private touch = false;
  /** When the last fling was let go (performance.now()). */
  private releasedAt = Number.NEGATIVE_INFINITY;
  /** The hover the fling's hand brought: it holds nothing until the pointer leaves it. */
  private ignoredHover: string | null = null;
  /** Where a mouse rests on the map (its last real move, with no button down), or null: none, or it pressed. */
  private resting: { x: number; y: number } | null = null;
  /** When the map was last told of the resting mouse (the frame's time). */
  private lastRecheck = 0;

  /** `following`: whether the camera follows a ship or plane now (fleet.ts): a fling then leaves it to the camera. */
  constructor(private readonly map: MapLibreMap, private readonly following: () => boolean = () => false) {
    const container = map.getContainer();
    container.addEventListener("pointerdown", this.onPress, { capture: true, passive: true });
    container.addEventListener("wheel", this.onPress, { capture: true, passive: true });
    container.addEventListener("pointermove", this.onWake, { capture: true, passive: true });
    container.addEventListener("pointermove", this.onPointer, { capture: true, passive: true });
    container.addEventListener("pointerdown", this.onPointer, { capture: true, passive: true });
    container.addEventListener("pointerleave", this.onLeave, { passive: true });
    document.addEventListener("keydown", this.onWake, { capture: true, passive: true });
    document.addEventListener("visibilitychange", this.onSeen);
    window.addEventListener("focus", this.onSeen);
    map.on("movestart", this.onMove);
    map.on("move", this.onMove);
    map.on("dragstart", this.onDragStart);
    map.on("drag", this.onDrag);
    map.on("dragend", this.onDragEnd);
    // A new style (the ball or the flat map, after a change of look) is drawn a moment after it is asked for.
    map.on("styledata", this.onStyle);
    bus.on("projection:set", () => this.check());
    // A ship or plane chosen: the camera's business (following wins).
    bus.on("fleet:select", (selection) => { if (selection) this.halt(); });
    // The Moon's close-up opened (moon.ts): it stops, and stays still after it closes until the next fling (no fling
    // can start meanwhile: dragging the map is off while it is open).
    bus.on("moon:inspect", ({ on }) => { if (on) this.halt(); });
    // Drawing a watched area (watchedmap.ts): the globe holds still under the pointer.
    bus.on("areas:draw", (ask) => { if (ask) this.halt(); });
    bus.on("window:minimised", () => {
      this.minimised = true;
      this.check();
    });
    this.calm.addEventListener("change", () => this.check());
    // Held under the pointer: every source of a hover card, and a group's marker (its ring menu's).
    bus.on("fleet:hover", (hover) => this.hovered("fleet", hover?.id));
    bus.on("camera:hover", (hover) => this.hovered("camera", hover?.id));
    bus.on("news:hover", (hover) => this.hovered("news", hover?.id));
    bus.on("race:hover", (hover) => this.hovered("race", hover?.key));
    bus.on("hazard:hover", (hover) => this.hovered("hazard", hover?.id));
    bus.on("infra:hover", (hover) => this.hovered("infra", hover?.id));
    bus.on("space:hover", (hover) => this.hovered("space", hover?.id));
    bus.on("world:hover", (hover) => this.hovered("world", hover?.id));
    bus.on("busy:hover", (hover) => this.hovered("busy", hover?.key));
    bus.on("sky:hover", (hover) => this.hovered("sky", hover?.body));
    // Each kind of group has its own say: a camera group's "left" never takes back a marker group's "onto".
    bus.on("group:hover", (hover) => this.hovered(`group-${hover.kind}`, hover.key ?? undefined));
    // Settings' dim comes between the pointer and the map: no hover holds it any more (it turns on, dimmed).
    bus.on("settings:shown", ({ open }) => { if (open) this.onLeave(); });
    bus.on("marker:group", (group) => {
      this.markerRing = group !== null;
      this.holdNow();
    });
    bus.on("camera:group", (group) => {
      this.cameraRing = group !== null;
      this.holdNow();
    });
    // The keyboard onto a marker or off it; the stops made anew (the one it was on may be gone).
    document.addEventListener("focusin", this.onFocus, { capture: true, passive: true });
    document.addEventListener("focusout", this.onFocus, { capture: true, passive: true });
    bus.on("marker:groups", () => this.holdNow());
    bus.on("camera:groups", () => this.holdNow());
    this.check();
  }

  probe(): SpinProbe {
    // What changed without an event (less motion asked for no longer, a style drawn) is heeded first.
    if (this.current() !== this.state) this.check();
    const facts = this.holdFacts();
    let speed = 0;
    if (this.frame) speed = this.flungAt > 0 ? this.speedNow || this.flungAt : spinPixelsPerSecond(this.map.getZoom());
    return {
      state: this.state, speed: Math.round(speed * 10) / 10, way: this.going ? this.way : null,
      steps: this.steps, flings: this.flings, reducedMotion: this.calm.matches, slow: this.slow, listening: true,
      held: this.held,
      holds: {
        hover: spinHoldWanted({ ...facts, ring: false, markerFocus: false }), ring: facts.ring, focus: facts.markerFocus,
      },
    };
  }

  // ------------------------------------------------------------------ inside

  /** A pointer pressed on the map, or the wheel: someone is at the PC, and it stops. */
  private readonly onPress = (): void => {
    const wasMinimised = this.minimised;
    this.minimised = false;
    this.resting = null;
    if (this.going) this.halt();
    else if (wasMinimised) this.check();
  };

  /** What kind of pointer is over the map: a finger's hover holds nothing. */
  private readonly onPointer = (event: PointerEvent): void => {
    const touch = event.pointerType === "touch";
    // Where a mouse rests: its own moves only (not the map told again of it, below), with no button down.
    if (touch || event.type !== "pointermove" || event.buttons !== 0) this.resting = null;
    else if (event.isTrusted) this.resting = { x: event.clientX, y: event.clientY };
    if (touch === this.touch) return;
    this.touch = touch;
    this.holdNow();
  };

  /** The pointer left the map (onto a toolbar, out of the window): no hover holds it any more. */
  private readonly onLeave = (): void => {
    this.resting = null;
    let any = false;
    for (const [source, key] of this.hovers) {
      if (key === null) continue;
      this.hovers.set(source, null);
      any = true;
    }
    if (!any) return;
    this.ignoredHover = null;
    this.holdNow();
  };

  private readonly onFocus = (): void => {
    this.holdNow();
  };

  /** A source of a hover card says what the pointer is over now (undefined: nothing). */
  private hovered(source: string, key: string | undefined): void {
    const next = key === undefined ? null : `${source} ${key}`;
    const was = this.hoverKey();
    this.hovers.set(source, next);
    const now = this.hoverKey();
    if (now !== was) {
      // Over nothing: the fling's hover is forgotten (the same marker later holds). One that comes with the
      // fling's hand holds nothing.
      if (now === null) this.ignoredHover = null;
      else if (hoverOfFling(performance.now(), this.releasedAt)) this.ignoredHover = now;
    }
    this.holdNow();
  }

  /** What the pointer is over now, as one key (the sources say so one at a time; the Moon or the Sun may add theirs). */
  private hoverKey(): string | null {
    let key: string | null = null;
    for (const one of this.hovers.values()) if (one !== null) key = key === null ? one : `${key}|${one}`;
    return key;
  }

  /** The keyboard on a marker: focus the mouse left there (a click in a ring menu) is not the keyboard's. */
  private markerFocused(): boolean {
    const active = document.activeElement;
    return active instanceof Element && active.closest(MARKER_FOCUS) !== null && active.matches(":focus-visible");
  }

  private holdFacts(): HoldFacts {
    return {
      hoverKey: this.hoverKey(), ignoredKey: this.ignoredHover, touch: this.touch,
      ring: this.markerRing || this.cameraRing, markerFocus: this.markerFocused(),
    };
  }

  /**
   * Holds the globe at once when something asks for it while it is going; lets it go after the grace once
   * nothing does.
   */
  private holdNow(): void {
    const wanted = this.going && spinHoldWanted(this.holdFacts());
    if (wanted) {
      window.clearTimeout(this.holdTimer);
      this.holdTimer = 0;
      if (!this.held) {
        this.held = true;
        this.check();
      }
      return;
    }
    if (!this.held || this.holdTimer) return;
    this.holdTimer = window.setTimeout(() => {
      this.holdTimer = 0;
      if (this.going && spinHoldWanted(this.holdFacts())) return;
      this.letGo();
      this.check();
    }, HOLD_GRACE_MS);
  }

  /** No hold any more, and no grace counting down. */
  private letGo(): void {
    window.clearTimeout(this.holdTimer);
    this.holdTimer = 0;
    this.held = false;
  }

  /** The pointer moved over the map, or a key was pressed: someone is at the PC, but it goes on turning. */
  private readonly onWake = (): void => {
    if (!this.minimised) return;
    this.minimised = false;
    this.check();
  };

  /**
   * A move of the map's not Spin's own stops it. MapLibre also tells of a
   * move when the map is only resized (the window resized, maximised or
   * restored, a side panel opened), with the camera unchanged and no
   * movement of its own under way: that is none. (A flight or a key's glide
   * tells of its start with the camera unchanged too, but under way: it stops
   * Spin at once, before Spin's next step could cut it.)
   */
  private readonly onMove = (_event: MapLibreEvent): void => {
    if (this.ours || !this.going) return;
    if (this.camera && !this.map.isMoving() && sameCamera(this.camera, this.cameraNow())) return;
    this.halt();
  };

  private readonly onStyle = (): void => {
    if (this.state !== this.current()) this.check();
  };

  private readonly onSeen = (): void => {
    if (!document.hidden) this.minimised = false;
    this.check();
  };

  private readonly onDragStart = (event: InputEvent): void => {
    this.samples = [{ at: inputTime(event.originalEvent?.timeStamp, performance.now()), lng: this.map.getCenter().lng }];
  };

  /** A frame of the drag: the middle of the map where the pointer's moves up to now put it (timed by the last). */
  private readonly onDrag = (event: InputEvent): void => {
    this.samples.push({ at: inputTime(event.originalEvent?.timeStamp, performance.now()), lng: this.map.getCenter().lng });
    if (this.samples.length > KEEP_SAMPLES) this.samples.shift();
  };

  /**
   * The drag let go: a fling sets the globe going. MapLibre starts its own
   * glide just after this event, in the same frame; it is ended before its
   * first frame (a microtask), and Spin carries the motion on instead. Timed
   * by the release itself (the pointer coming up), which may be well before
   * this frame when the frame is late.
   */
  private readonly onDragEnd = (event: InputEvent): void => {
    const releasedAt = inputTime(event.originalEvent?.timeStamp, performance.now());
    const lng = this.map.getCenter().lng;
    const samples = this.samples;
    this.samples = [];
    // The map moved since the last drag event (the release's own last move): that counts too.
    if (samples.length > 0 && samples[samples.length - 1]!.lng !== lng) samples.push({ at: releasedAt, lng });
    const fling = flingOf(samples, releasedAt, this.map.getZoom());
    if (!fling) return;
    // (A drag lets go of what the camera followed, the object staying selected: the fling then counts.)
    if (this.following()) return;
    // Only where it may turn: on the ball, zoomed out, in sight, with motion allowed and a PC fast enough.
    this.going = true;
    this.flungAt = fling.pixelsPerSecond;
    const may = this.current();
    if (may !== "flung" && may !== "turning") {
      this.going = false;
      this.flungAt = 0;
      return;
    }
    this.way = fling.way;
    this.flungFor = 0;
    this.flings++;
    // The hand is still moving: what is under the pointer now, or comes under it in a moment, holds nothing.
    this.releasedAt = performance.now();
    this.ignoredHover = this.hoverKey();
    this.letGo();
    // MapLibre's glide would turn the map back to north when it is let go a little off it: Spin does so instead.
    const snap = (this.map as unknown as { _bearingSnap?: number })._bearingSnap ?? BEARING_SNAP;
    this.northing = snapsNorth(this.map.getBearing(), snap);
    this.camera = this.cameraNow();
    queueMicrotask(() => {
      if (this.going && this.flungAt > 0) this.map.stop();
    });
    this.check();
  };

  private cameraNow(): Camera {
    const { lng, lat } = this.map.getCenter();
    return { lng, lat, zoom: this.map.getZoom(), bearing: this.map.getBearing(), pitch: this.map.getPitch() };
  }

  /** Stopped by the user or anything else: still until the next fling. */
  private halt(): void {
    if (!this.going) return;
    this.going = false;
    this.flungAt = 0;
    this.northing = false;
    this.camera = null;
    this.letGo();
    this.check();
  }

  private current(): SpinState {
    return spinState({
      reducedMotion: this.calm.matches, slow: this.slow,
      globe: drawnProjection(this.map) === "globe", zoom: this.map.getZoom(),
      going: this.going, hidden: document.hidden || this.minimised, held: this.held, fast: this.flungAt > 0,
    });
  }

  /** Brings the loop in line with what may happen now, and tells the bus when that changes. */
  private check(): void {
    const state = this.current();
    // Less motion asked for, too slow a PC, the flat map: stopped, until the next fling.
    if (state === "reduced-motion" || state === "slow" || state === "flat") {
      this.going = false;
      this.flungAt = 0;
      this.northing = false;
      this.camera = null;
    }
    // Nothing to hold once it is not going.
    if (!this.going && (this.held || this.holdTimer)) this.letGo();
    // Paused: back in sight, or let go, it goes on at the slow speed.
    if (state === "hidden" || state === "held") this.flungAt = 0;
    this.state = state;
    if (state === "flung" || state === "turning") this.start();
    else this.stop();
    fastNow = state === "flung";
    if (state !== this.said) {
      this.said = state;
      bus.emit("spin:shown", { state });
    }
  }

  private start(): void {
    if (this.frame) return;
    turningNow = true;
    this.lastFrameAt = 0;
    this.lastStepAt = performance.now();
    this.frame = requestAnimationFrame(this.step);
  }

  private stop(): void {
    turningNow = false;
    this.speedNow = 0;
    if (!this.frame) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  /** Each animation frame while it turns: a step every frame while it is faster than the slow speed, then every STEP_MS. */
  private readonly step = (time: number): void => {
    this.frame = requestAnimationFrame(this.step);
    // Whatever changed without an event of its own (the zoom, the window hidden) is heeded here.
    if (this.current() !== this.state) {
      this.check();
      if (!this.frame) return;
    }
    const fast = this.flungAt > 0;
    // Watched at the slow speed only: in the fast start tiles come in quickly, no fault of the PC's.
    if (fast) this.lastFrameAt = 0;
    else if (this.watch(time)) return;
    if (!fast && time - this.lastStepAt < STEP_MS) return;
    const seconds = Math.min(0.1, Math.max(0, time - this.lastStepAt) / 1000);
    this.lastStepAt = time;
    if (seconds === 0) return;
    const zoom = this.map.getZoom();
    const slowSpeed = spinPixelsPerSecond(zoom);
    let pixels: number;
    let settled = false;
    if (fast) {
      const from = this.flungFor;
      this.flungFor += seconds;
      pixels = flingDistance(this.flungAt, slowSpeed, this.flungFor) - flingDistance(this.flungAt, slowSpeed, from);
      this.speedNow = flingSpeed(this.flungAt, slowSpeed, this.flungFor);
      settled = flingSettled(this.flungAt, slowSpeed, this.flungFor);
    } else {
      pixels = slowSpeed * seconds;
      this.speedNow = slowSpeed;
    }
    const centre = this.map.getCenter();
    const center: [number, number] = [turnedLongitude(centre.lng, this.way, pixels / pixelsPerDegree(zoom)), centre.lat];
    let bearing: number | undefined;
    if (this.northing) {
      bearing = bearingToNorth(this.map.getBearing(), seconds);
      if (bearing === 0) this.northing = false;
    }
    this.ours = true;
    try {
      this.map.jumpTo(bearing === undefined ? { center } : { center, bearing });
    } finally {
      this.ours = false;
    }
    this.camera = this.cameraNow();
    this.steps++;
    this.recheck(time);
    if (settled) {
      this.flungAt = 0;
      this.check();
    }
  };

  /**
   * A mouse resting on the map: the map is told of it again (a move to where it already is), every RECHECK_MS, so
   * that deck.gl, the Moon and the Sun look again at what has turned in under it; a hover that comes of it holds the
   * globe as any other. Only where the map itself is under the mouse (not a card or a panel over it).
   */
  private recheck(time: number): void {
    const at = this.resting;
    if (!at || this.touch || time - this.lastRecheck < RECHECK_MS) return;
    this.lastRecheck = time;
    const under = document.elementFromPoint(at.x, at.y);
    if (!(under instanceof HTMLCanvasElement) || !this.map.getContainer().contains(under)) return;
    const canvas = this.map.getCanvas();
    const where = { clientX: at.x, clientY: at.y, bubbles: true, cancelable: true, view: window };
    canvas.dispatchEvent(new PointerEvent("pointermove", { ...where, pointerType: "mouse", isPrimary: true }));
    canvas.dispatchEvent(new MouseEvent("mousemove", where));
  }

  /** The first frames while it turns, once a page: too slow a PC stops it (true: stopped). */
  private watch(time: number): boolean {
    if (this.gaps.length >= WATCH_FRAMES) return false;
    if (this.lastFrameAt > 0) this.gaps.push(time - this.lastFrameAt);
    this.lastFrameAt = time;
    if (!tooSlow(this.gaps)) return false;
    this.slow = true;
    console.info(`spin: stopped, the map was drawn too slowly while the globe turned (${this.gaps.length} frames `
      + "watched); a fling will not set it turning again until the app is opened again");
    this.check();
    return true;
  }
}

/** The same camera (Spin's own, unchanged by a resize). */
function sameCamera(a: Camera, b: Camera): boolean {
  return a.lng === b.lng && a.lat === b.lat && a.zoom === b.zoom && a.bearing === b.bearing && a.pitch === b.pitch;
}
