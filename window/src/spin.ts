// Spin (docs/ARCHITECTURE.md, "Sky and spin"): the globe turns slowly by
// itself, eastward as the earth does, while nobody uses the map. The switch is
// in Settings, Display (the setting `globe_spin`, off at first).
//
// It never fights the user: a pointer pressed or moved on the map, the wheel,
// a key on the map, any move of the map that is not its own (a drag, a zoom,
// a flight to a news item, the camera following a ship) stops it at once,
// and it goes on only after REST_MS of quiet. It does not turn while a ship
// or plane is selected (following wins), while the window is hidden or
// minimised (the engine's "window:minimised"; it goes on once the window is
// seen or used again), on the flat map, or at all when Windows asks for less
// motion. Should the map be drawn too slowly while it turns (the wind's rule:
// the median of the first 90 frames over 34 ms), it stops for this page's
// life and the switch says why.
//
// Switched off it costs nothing: no listener, no timer, no frame.

import type { Map as MapLibreMap, MapLibreEvent } from "maplibre-gl";

import { bus } from "./bus";
import { drawnProjection } from "./map";
import { REST_MS, spinState, spunLongitude, STEP_MS, tooSlow, WATCH_FRAMES } from "./spinlogic";
import type { SpinState } from "./spinlogic";

let turningNow = false;

/** True while the globe turns by itself: the map's moves are Spin's, not the user's (infra.ts places its names less often). */
export function spinning(): boolean {
  return turningNow;
}

/** What Spin does, for the tests and the console (window.__maats.spin()). */
export interface SpinProbe {
  state: SpinState;
  /** Steps taken since the page opened (each moves the map a little). */
  steps: number;
  reducedMotion: boolean;
  slow: boolean;
  /** Listening to the map and the page (only while switched on). */
  listening: boolean;
}

export class Spin {
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private wanted = false;
  private state: SpinState = "off";
  private slow = false;
  private minimised = false;
  /** When the user last touched the map, or the map last moved by anyone's doing but Spin's (performance.now()). */
  private touchedAt = -Infinity;
  private frame = 0;
  private timer: number | undefined;
  private lastFrameAt = 0;
  private lastStepAt = 0;
  private readonly gaps: number[] = [];
  private ours = false;
  private steps = 0;
  private listening = false;
  private said: SpinState | null = null;

  constructor(private readonly map: MapLibreMap) {
    bus.on("state", (state) => this.want(state.settings.globe_spin === true));
    bus.on("projection:set", () => this.check());
    // A ship or plane chosen, or let go: the camera's business first, then a rest.
    bus.on("fleet:select", () => this.touched(true));
    // Heeded only while switched on: what says the window is back (the focus, the pointer) is listened to only then.
    bus.on("window:minimised", () => {
      if (!this.listening) return;
      this.minimised = true;
      this.check();
    });
    this.calm.addEventListener("change", () => this.check());
    // Said at once: the switch tells of less motion asked for even before it is switched on.
    this.check();
  }

  probe(): SpinProbe {
    return {
      state: this.state, steps: this.steps, reducedMotion: this.calm.matches, slow: this.slow, listening: this.listening,
    };
  }

  // ------------------------------------------------------------------ inside

  private want(on: boolean): void {
    if (on === this.wanted) return;
    this.wanted = on;
    // Whatever was minimised before is over: someone is at the PC (switched on with a click, or the page just opened).
    this.minimised = false;
    this.listen(on);
    this.check();
  }

  private readonly onTouch = (): void => {
    // Someone is at the PC: the window is not minimised any more.
    this.minimised = false;
    this.touched();
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    // Keys on the map (its arrows, + and -) or on the page itself, not typing in a panel.
    const target = event.target;
    if (target === document.body || (target instanceof Node && this.map.getContainer().contains(target))) this.onTouch();
  };

  private readonly onMove = (_event: MapLibreEvent): void => {
    if (!this.ours) this.touched();
  };

  private readonly onStyle = (): void => {
    if (this.state !== this.current()) this.check();
  };

  private readonly onSeen = (): void => {
    if (document.hidden) {
      this.check();
      return;
    }
    this.minimised = false;
    this.check();
  };

  /** Listens only while switched on. */
  private listen(on: boolean): void {
    if (on === this.listening) return;
    this.listening = on;
    const container = this.map.getContainer();
    if (on) {
      container.addEventListener("pointerdown", this.onTouch, { capture: true });
      container.addEventListener("pointermove", this.onTouch, { capture: true, passive: true });
      container.addEventListener("wheel", this.onTouch, { capture: true, passive: true });
      document.addEventListener("keydown", this.onKey, { capture: true });
      document.addEventListener("visibilitychange", this.onSeen);
      window.addEventListener("focus", this.onSeen);
      this.map.on("movestart", this.onMove);
      this.map.on("move", this.onMove);
      // A new style (the ball or the flat map, after a change of look) is drawn a moment after it is asked for.
      this.map.on("styledata", this.onStyle);
    } else {
      container.removeEventListener("pointerdown", this.onTouch, { capture: true });
      container.removeEventListener("pointermove", this.onTouch, { capture: true });
      container.removeEventListener("wheel", this.onTouch, { capture: true });
      document.removeEventListener("keydown", this.onKey, { capture: true });
      document.removeEventListener("visibilitychange", this.onSeen);
      window.removeEventListener("focus", this.onSeen);
      this.map.off("movestart", this.onMove);
      this.map.off("move", this.onMove);
      this.map.off("styledata", this.onStyle);
    }
  }

  /**
   * The user (or anyone but Spin) moved the map: stop now, and look again once
   * it has been quiet long enough. Already resting with that look pending,
   * nothing more is done (a moving pointer or a drag comes 60 times a second):
   * the look works out the rest still to go. `always`: look again now all the
   * same (a ship or plane chosen changes more than the rest).
   */
  private touched(always = false): void {
    this.touchedAt = performance.now();
    if (!this.wanted) return;
    if (!always && this.state === "resting" && this.timer !== undefined) return;
    this.check();
  }

  private current(): SpinState {
    const selection = bus.latest("fleet:select");
    return spinState({
      wanted: this.wanted, reducedMotion: this.calm.matches, slow: this.slow,
      globe: drawnProjection(this.map) === "globe", zoom: this.map.getZoom(),
      hidden: document.hidden || this.minimised,
      selected: selection !== undefined && selection !== null,
      quietMs: performance.now() - this.touchedAt,
    });
  }

  /** Brings the loop and the timer in line with what may happen now, and tells the switch. */
  private check(): void {
    const state = this.current();
    this.state = state;
    window.clearTimeout(this.timer);
    this.timer = undefined;
    if (state === "turning") this.start();
    else this.stop();
    // Resting: look again once the rest is over (a newer touch moves this on).
    if (state === "resting") {
      this.timer = window.setTimeout(() => this.check(), Math.max(50, REST_MS - (performance.now() - this.touchedAt) + 20));
    }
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
    if (!this.frame) return;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  private readonly step = (time: number): void => {
    this.frame = requestAnimationFrame(this.step);
    // Whatever changed without an event of its own (the zoom, the window hidden) ends it here.
    if (this.current() !== "turning") {
      this.check();
      return;
    }
    if (this.watch(time)) return;
    if (time - this.lastStepAt < STEP_MS) return;
    const seconds = Math.min(0.1, (time - this.lastStepAt) / 1000);
    this.lastStepAt = time;
    const centre = this.map.getCenter();
    this.ours = true;
    try {
      this.map.jumpTo({ center: [spunLongitude(centre.lng, this.map.getZoom(), seconds), centre.lat] });
    } finally {
      this.ours = false;
    }
    this.steps++;
  };

  /** The first frames while it turns, once a page: too slow a PC stops it (true: stopped). */
  private watch(time: number): boolean {
    if (this.gaps.length >= WATCH_FRAMES) return false;
    if (this.lastFrameAt > 0) this.gaps.push(time - this.lastFrameAt);
    this.lastFrameAt = time;
    if (!tooSlow(this.gaps)) return false;
    this.slow = true;
    console.info(`spin: stopped, the map was drawn too slowly while it turned (${this.gaps.length} frames watched)`);
    this.check();
    return true;
  }
}
