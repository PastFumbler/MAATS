// The wind on the map (docs/ARCHITECTURE.md, "Weather maps", "Wind"): moving
// lines with short fading trails, drawn in the fleet's deck.gl overlay as its
// lowest underlay (under ships, planes and everything else of the overlay),
// from the engine's wind numbers (GET /api/wx/field/wind/<run>/<hour>).
//
// What it costs: the particles move on the CPU STEPS_PER_SECOND times a
// second (a bilinear look-up each, windlogic.ts), and their lines are handed
// to deck.gl as ready-made number columns (binary attributes) only when they
// moved; the frames between draw the same columns again. While the map is
// dragged, zoomed or flies they go on moving and are drawn (the owner asked
// for this on 9 December 2026): they lie on the ground, so they go with it;
// one that leaves the view starts again inside it, and a zoom by more than
// RESCATTER_ZOOM spreads them all afresh over the new view (else a zoom out
// would leave them bunched in the old one).
//
// Still arrows on a thinned grid stand in for them when Windows asks for
// less motion (prefers-reduced-motion) or when the frames got too slow with
// the particles on (FRAME_BUDGET_MS); they stay until the wind is switched
// off. They lie on the ground (a grid of whole steps), worked out for the
// view and a margin around it, and again only when the map rests outside
// that box, at another zoom or size, or for other numbers: a map that
// follows a ship or plane (a small move every frame) costs nothing more.
//
// A step that will not come (not published yet, or unreadable) shows no
// wind, as the colour maps show no picture: never another time's wind.
//
// On the ball (globe.ts) a line has no test of its own for the far side: the
// lines carry FAR_SIDE, and a particle that goes round the edge of the ball
// starts again on the near side.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { LineLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Underlay } from "./fleet";
import { FAR_SIDE } from "./globe";
import { drawnProjection, horizon, nearSide } from "./map";
import type { Ink } from "./palette";
import { spinningFast } from "./spin";
import {
  ARROW_MARGIN, arrowSpacing, ARROWS_MOST, particleCount, Particles, readWindField, STEPS_PER_SECOND, strength, TRAIL,
  trailLines, viewHolds, widenView, windArrows, windView,
} from "./windlogic";
import { keepsLastPicture } from "./wxlogic";
import type { WindField, WindView } from "./windlogic";

/** The map's tiles are 512 pixels: degrees per pixel at a zoom follow from it. */
const TILE_SIZE = 512;
const LINE_PIXELS = 1.3;
const ARROW_PIXELS = 1.6;
/** Full strength of a line: almost opaque. */
const OPACITY = 225;
/** The particles' first seconds are watched: a median frame slower than this means arrows instead. */
const FRAME_BUDGET_MS = 34;
const WATCH_FRAMES = 90;
/** The particles' own work per step, on average over the watched frames, may not be more than this. */
const STEP_BUDGET_MS = 6;
/** A zoom by more than this (in either direction) since they were last spread spreads them afresh. */
const RESCATTER_ZOOM = 0.35;

export type WindMode = "particles" | "arrows";

/** What is drawn, for the tests and the console (window.__maats.wind()). */
export interface WindProbe {
  mode: WindMode;
  /** Why arrows: the PC asks for less motion, or the particles were too slow. Null with particles. */
  reason: "reduced-motion" | "slow" | null;
  /** The numbers drawn: their address and the time they are for; whether the map is moving (the lines go on). */
  field: string | null; valid: number | null; moving: boolean;
  particles: number; lines: number; arrows: number;
  /** How many times the arrows were worked out since the wind came on. */
  arrowBuilds: number;
  /** Steps made since the wind came on, and the particles' own work per step, in milliseconds (average). */
  steps: number; stepMs: number;
  /**
   * Heads of particles drawn that are off the map's canvas or behind the ball, as the map itself places
   * them (map.project), not as the particles' own view says: 0 when they are where the map is.
   */
  outside: number;
  /** A few particles' heads [lon, lat], for the tests. */
  sample: [number, number][];
}

interface Columns { from: Float32Array; to: Float32Array; colours: Uint8Array; }

export class WindLayer implements Underlay {
  private field: WindField | null = null;
  private fieldUrl: string | null = null;
  private asked: string | null = null;
  private on = false;
  private particles: Particles | null = null;
  /** Two sets of columns, used in turn, so that deck.gl always gets new ones to upload. */
  private columns: [Columns, Columns] | null = null;
  private turn = 0;
  private data: { length: number; attributes: Record<string, unknown> } | null = null;
  private drawnLines = 0;
  private view: WindView | null = null;
  private moving = false;
  /** Degrees per pixel when the particles were last spread over the view. */
  private spreadAt = 0;
  private lastStep = 0;
  private steps = 0;
  private stepTime = 0;
  private colourKey = "";
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private slow = false;
  private frameGaps: number[] = [];
  private lastFrame = 0;
  private arrowData: { length: number; attributes: Record<string, unknown> } | null = null;
  private arrowCount = 0;
  private arrowsFor = "";
  /** The box the arrows were worked out for (the view and its margin). */
  private arrowBox: WindView | null = null;
  private arrowBuilds = 0;

  constructor(private readonly map: MapLibreMap) {
    bus.on("state", () => this.update());
    bus.on("wxmaps", () => this.update());
    this.calm.addEventListener("change", () => { this.arrowsFor = ""; });
    map.on("resize", () => { this.particles = null; });
  }

  // ----------------------------------------------------------------- outside

  probe(): WindProbe | null {
    if (!this.on) return null;
    const particles = this.particles;
    let outside = 0;
    const sample: [number, number][] = [];
    if (particles && this.view && this.mode() === "particles" && !this.moving) {
      // Where the map itself draws each head: on its canvas, and on the side of the ball facing the viewer.
      const canvas = this.map.getCanvas();
      const width = canvas.clientWidth, height = canvas.clientHeight;
      const seen = nearSide(this.map);
      for (let p = 0; p < particles.count; p++) {
        // New ones (no line yet) and spent ones (one that has just left the view: drawn once more, then elsewhere) aside.
        if (particles.age[p] === 0 || particles.age[p]! >= particles.life[p]!) continue;
        const at = 2 * (p * TRAIL + particles.head);
        const lon = particles.places[at]!, lat = particles.places[at + 1]!;
        if (sample.length < 400) sample.push([lon, lat]);
        const { x, y } = this.map.project([lon, lat]);
        if (!seen(lon, lat) || !(x >= -1 && x <= width + 1 && y >= -1 && y <= height + 1)) outside++;
      }
    }
    return {
      mode: this.mode(), reason: this.reason(), field: this.fieldUrl, valid: this.field?.valid ?? null,
      moving: this.moving, particles: particles?.count ?? 0, lines: this.mode() === "particles" ? this.drawnLines : 0,
      arrows: this.mode() === "arrows" ? this.arrowCount : 0, arrowBuilds: this.arrowBuilds, steps: this.steps,
      stepMs: this.steps ? this.stepTime / this.steps : 0, outside, sample,
    };
  }

  // ------------------------------------------------------- the Underlay side

  owns(): boolean {
    return false;                      // nothing of the wind can be pointed at
  }

  hover(_info: PickingInfo | null): void {}

  click(_info: PickingInfo): void {}

  layers(zoom: number, scale: number, ink: Ink): Layer[] {
    if (!this.on || !this.field) return [];
    const now = performance.now();
    // While the map moves by hand or flies the lines go on; the arrows are worked out again only at rest.
    this.moving = this.map.isMoving();
    if (this.moving && this.mode() === "arrows") {
      this.lastFrame = 0;
      return this.arrowData ? [this.arrowLayer(ink, scale)] : [];
    }
    const view = this.currentView(zoom);
    if (this.mode() === "arrows") {
      // Not the exact view: the arrows lie on the ground, and are kept while the view stays inside their box.
      const canvas = this.map.getCanvas();
      const key = `${this.fieldUrl} ${view.degreesPerPixel} ${view.globe} ${canvas.clientWidth}x${canvas.clientHeight}`;
      if (key !== this.arrowsFor || !this.arrowBox || !viewHolds(this.arrowBox, view)) {
        this.makeArrows(view, key, canvas.clientWidth, canvas.clientHeight);
      }
      return this.arrowData ? [this.arrowLayer(ink, scale)] : [];
    }
    // Frames are watched only at rest: a drag, a flight or the fast start of the globe spun by a fling (spin.ts: its
    // own jumps are no move to MapLibre) brings tiles in quickly, which is no fault of the lines. At Spin's slow
    // speed after it they are watched as at rest.
    if (this.moving || spinningFast()) this.lastFrame = 0;
    else this.watchFrames(now);
    const canvas = this.map.getCanvas();
    if (!this.particles) {
      this.particles = new Particles(particleCount(canvas.clientWidth, canvas.clientHeight));
      const lines = this.particles.count * (TRAIL - 1);
      const columns = (): Columns => ({
        from: new Float32Array(2 * lines), to: new Float32Array(2 * lines), colours: new Uint8Array(4 * lines),
      });
      this.columns = [columns(), columns()];
      this.particles.scatter(view);
      this.spreadAt = view.degreesPerPixel;
      this.lastStep = 0;
    } else if (Math.abs(Math.log2(view.degreesPerPixel / this.spreadAt)) > RESCATTER_ZOOM) {
      this.particles.scatter(view);
      this.spreadAt = view.degreesPerPixel;
    }
    this.view = view;
    const colour = [...ink.label.slice(0, 3), OPACITY];
    const colourKey = colour.join(",");
    if (now - this.lastStep >= 1000 / STEPS_PER_SECOND - 2 || !this.data || colourKey !== this.colourKey) {
      const started = performance.now();
      if (now - this.lastStep >= 1000 / STEPS_PER_SECOND - 2) {
        this.particles.step(this.field, view);
        this.lastStep = now;
        this.steps++;
      }
      this.colourKey = colourKey;
      this.turn = 1 - this.turn;
      const columns = this.columns![this.turn]!;
      this.drawnLines = trailLines(this.particles, colour, columns.from, columns.to, columns.colours);
      this.data = {
        length: this.particles.count * (TRAIL - 1),
        attributes: {
          getSourcePosition: { value: columns.from, size: 2 },
          getTargetPosition: { value: columns.to, size: 2 },
          getColor: { value: columns.colours, size: 4, normalized: true },
        },
      };
      this.stepTime += performance.now() - started;
    }
    return [new LineLayer({
      id: "wind-lines",
      data: this.data as never,
      widthUnits: "pixels",
      getWidth: LINE_PIXELS * scale,
      extensions: FAR_SIDE,
    })];
  }

  // ------------------------------------------------------------------ inside

  private mode(): WindMode {
    return this.reason() === null ? "particles" : "arrows";
  }

  private reason(): WindProbe["reason"] {
    if (this.calm.matches) return "reduced-motion";
    return this.slow ? "slow" : null;
  }

  /** The view as the particles need it: the box (running longitudes), the scale, and the near side of the ball. */
  private currentView(zoom: number): WindView {
    const bounds = this.map.getBounds();
    const globe = drawnProjection(this.map) === "globe";
    return windView(bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth(), zoom, TILE_SIZE,
      horizon(this.map), globe);
  }

  /** The first seconds of the particles: too slow a screen gets the arrows instead. */
  private watchFrames(now: number): void {
    if (this.slow || this.frameGaps.length >= WATCH_FRAMES) return;
    if (this.lastFrame > 0) this.frameGaps.push(now - this.lastFrame);
    this.lastFrame = now;
    if (this.frameGaps.length < WATCH_FRAMES) return;
    const sorted = [...this.frameGaps].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)]!;
    const work = this.steps ? this.stepTime / this.steps : 0;
    if (median > FRAME_BUDGET_MS || work > STEP_BUDGET_MS) {
      this.slow = true;
      this.arrowsFor = "";
      console.info(`wind: arrows instead of moving lines (median frame ${median.toFixed(1)} ms, `
        + `${work.toFixed(1)} ms a step)`);
    }
  }

  private makeArrows(view: WindView, key: string, width: number, height: number): void {
    this.arrowsFor = key;
    this.arrowBox = widenView(view, ARROW_MARGIN);
    this.arrowBuilds++;
    const wider = 1 + 2 * ARROW_MARGIN;
    const arrows = this.field
      ? windArrows(this.field, this.arrowBox, arrowSpacing(width * wider, height * wider), ARROWS_MOST) : [];
    const lines = arrows.length * 3;
    const from = new Float32Array(2 * lines), to = new Float32Array(2 * lines), alpha = new Uint8Array(lines);
    arrows.forEach((arrow, n) => {
      arrow.lines.forEach((line, k) => {
        const at = n * 3 + k;
        from[2 * at] = line[0];
        from[2 * at + 1] = line[1];
        to[2 * at] = line[2];
        to[2 * at + 1] = line[3];
        alpha[at] = Math.round(OPACITY * strength(arrow.speed));
      });
    });
    this.arrowCount = arrows.length;
    this.arrowData = {
      length: lines,
      attributes: {
        getSourcePosition: { value: from, size: 2 },
        getTargetPosition: { value: to, size: 2 },
        alpha,
      },
    };
  }

  private arrowLayer(ink: Ink, scale: number): Layer {
    const data = this.arrowData!;
    const alpha = data.attributes.alpha as Uint8Array;
    const [r, g, b] = ink.label;
    const key = `${r},${g},${b}`;
    if ((data as { colourKey?: string }).colourKey !== key) {
      const colours = new Uint8Array(4 * data.length);
      for (let k = 0; k < data.length; k++) colours.set([r, g, b, alpha[k]!], 4 * k);
      data.attributes = { ...data.attributes, getColor: { value: colours, size: 4, normalized: true } };
      (data as { colourKey?: string }).colourKey = key;
      this.arrowData = { ...data };
    }
    return new LineLayer({
      id: "wind-arrows",
      data: this.arrowData as never,
      widthUnits: "pixels",
      getWidth: ARROW_PIXELS * scale,
      extensions: FAR_SIDE,
    });
  }

  /** Follows the switch and the engine: fetches the numbers of the step shown, once each. */
  private update(): void {
    const on = bus.latest("state")?.layers.wind === true;
    if (!on) {
      if (this.on) this.reset();
      return;
    }
    this.on = true;
    const wx = bus.latest("wxmaps");
    const shown = wx?.on ? wx.layers.wind : undefined;
    const field = shown?.field ?? null;
    if (!field) {
      // A step that will not come (not published yet, or unreadable): no wind is drawn, so that the map
      // never shows another time's meanwhile (as the colour maps, keepsLastPicture). A step on its way:
      // the lines of the one before keep moving meanwhile.
      if (shown?.on && !keepsLastPicture(shown)) this.dropDrawn();
      return;
    }
    if (field === this.fieldUrl || field === this.asked) return;
    this.asked = field;
    void (async () => {
      try {
        const answer = await fetch(`${location.origin}${field}`);
        if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
        const made = readWindField(await answer.arrayBuffer());
        if (!made) throw new Error("the wind's numbers could not be read");
        if (this.asked !== field || !this.on) return;
        this.field = made;
        this.fieldUrl = field;
        this.arrowsFor = "";
      } catch (error) {
        console.warn("could not read the wind", error);
        if (this.asked === field) this.asked = null;
      }
    })();
  }

  /** Nothing of the wind is drawn, and nothing on its way is taken: the numbers, the particles, the arrows. */
  private dropDrawn(): void {
    this.field = null;
    this.fieldUrl = this.asked = null;
    this.particles = null;
    this.columns = null;
    this.data = null;
    this.view = null;
    this.arrowData = null;
    this.arrowsFor = "";
    this.arrowBox = null;
    this.arrowCount = this.drawnLines = 0;
  }

  private reset(): void {
    this.on = false;
    this.dropDrawn();
    this.arrowBuilds = 0;
    this.slow = false;
    this.frameGaps = [];
    this.lastFrame = 0;
    this.steps = 0;
    this.stepTime = 0;
    this.moving = false;
  }
}
