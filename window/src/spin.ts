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
// Still, it costs nothing but a few passive listeners: no timer, no frame.

import type { Map as MapLibreMap, MapLibreEvent } from "maplibre-gl";

import { bus } from "./bus";
import { drawnProjection } from "./map";
import {
  bearingToNorth, flingDistance, flingOf, flingSettled, flingSpeed, inputTime, pixelsPerDegree, snapsNorth,
  spinPixelsPerSecond, spinState, STEP_MS, tooSlow, turnedLongitude, WATCH_FRAMES,
} from "./spinlogic";
import type { DragSample, SpinState, SpinWay } from "./spinlogic";

/** The drag's last moves kept to measure a fling by (a move a frame: more than FLING_WINDOW_MS of them). */
const KEEP_SAMPLES = 16;
/** MapLibre's own bearingSnap (its default), should the map not say. */
const BEARING_SNAP = 7;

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

  /** `following`: whether the camera follows a ship or plane now (fleet.ts): a fling then leaves it to the camera. */
  constructor(private readonly map: MapLibreMap, private readonly following: () => boolean = () => false) {
    const container = map.getContainer();
    container.addEventListener("pointerdown", this.onPress, { capture: true, passive: true });
    container.addEventListener("wheel", this.onPress, { capture: true, passive: true });
    container.addEventListener("pointermove", this.onWake, { capture: true, passive: true });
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
    bus.on("window:minimised", () => {
      this.minimised = true;
      this.check();
    });
    this.calm.addEventListener("change", () => this.check());
    this.check();
  }

  probe(): SpinProbe {
    // What changed without an event (less motion asked for no longer, a style drawn) is heeded first.
    if (this.current() !== this.state) this.check();
    let speed = 0;
    if (this.frame) speed = this.flungAt > 0 ? this.speedNow || this.flungAt : spinPixelsPerSecond(this.map.getZoom());
    return {
      state: this.state, speed: Math.round(speed * 10) / 10, way: this.going ? this.way : null,
      steps: this.steps, flings: this.flings, reducedMotion: this.calm.matches, slow: this.slow, listening: true,
    };
  }

  // ------------------------------------------------------------------ inside

  /** A pointer pressed on the map, or the wheel: someone is at the PC, and it stops. */
  private readonly onPress = (): void => {
    const wasMinimised = this.minimised;
    this.minimised = false;
    if (this.going) this.halt();
    else if (wasMinimised) this.check();
  };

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
    this.check();
  }

  private current(): SpinState {
    return spinState({
      reducedMotion: this.calm.matches, slow: this.slow,
      globe: drawnProjection(this.map) === "globe", zoom: this.map.getZoom(),
      going: this.going, hidden: document.hidden || this.minimised, fast: this.flungAt > 0,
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
    // Paused: back in sight it goes on at the slow speed.
    if (state === "hidden") this.flungAt = 0;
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
    if (settled) {
      this.flungAt = 0;
      this.check();
    }
  };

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
