// The globe's sky (docs/ARCHITECTURE.md, "Sky and spin"): the bright stars at
// their true places, turning with the earth, and the Moon as a plain grey
// sphere in its true direction from the earth's centre (much nearer than it
// is, so that it shows beside the ball), lit from the Sun's side. Shown on the
// ball only; the flat map is as before.
//
// One 2D canvas (#sky), the first thing in #map: under the map's own canvas
// (whose ball hides whatever lies behind it, and whose air glows over it) and
// under deck.gl's (ships, planes, labels), so the sky is never drawn over the
// earth, over anything the app tracks, or over a panel. It takes no pointer:
// the Moon's card comes from the map's pointer, worked out here.
//
// Drawn with the frame the map draws (MapLibre's "render"), and only when the
// view changed or the sky's time moved on (every 20 seconds): the stars are
// unit vectors worked out once (skylogic.ts starField), projected with a
// handful of sums each, grouped by brightness into a few canvas calls; nothing
// is made per star per frame. Worked out on this PC: no request is made.

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { GLOBE_FLAT_FROM_ZOOM } from "./globelogic";
import { HYG_STARS } from "./hygstars";
import { drawnProjection } from "./map";
import {
  gmst, moonAt, moonDrawn, onMoon, pointUnder, skyShows, skyView, STAR_GROUPS, starField,
} from "./skylogic";
import type { MoonDrawn, MoonPlace, SkyPlace, SkyView, StarField } from "./skylogic";
import { subsolar } from "./sunlogic";

/** The sky's time moves on this often (the stars drift 0.08 degree in 20 seconds: well under a pixel at world zoom). */
const SKY_EVERY_MS = 20_000;
/** The stars' places are brought to the date again after this long (precession: 0.004 degree a month). */
const PRECESS_AGAIN_MS = 30 * 86_400_000;
/** The stars' colour: a cool white. */
const STAR_RGB = "236, 241, 255";
/** On the light looks the space round the ball is a lighter navy: the stars a little fainter there. */
const STAR_STRENGTH: Readonly<Record<string, number>> = { light: 0.7, neon: 0.8, terrain: 0.8 };
/** The Moon: its lit side and its dark side. */
const MOON_LIT = "#b8b8b3";
const MOON_DARK = "#34363b";

/** What the sky draws, for the tests and the console (window.__maats.sky.probe()). */
export interface SkyProbe {
  /** Drawn now (the ball, zoomed out far enough for space to show round it). */
  drawn: boolean;
  /** Stars drawn in the window (outside the ball's disc), and the radius of that disc in CSS pixels. */
  stars: number; disc: number;
  /** The moment the sky is drawn for (milliseconds since 1970), and whether the clock is a test's. */
  ms: number; testClock: boolean;
  /** Sidereal time then (degrees). */
  sidereal: number;
  /** The Moon: where it is drawn (CSS pixels of the map), whether it can be pointed at, and the point under it. */
  moon: { x: number; y: number; r: number; clear: boolean; lat: number; lon: number; km: number } | null;
  /** The sky has been drawn this many times since the page opened. */
  draws: number;
}

export class Sky {
  private readonly canvas: HTMLCanvasElement;
  private readonly context: CanvasRenderingContext2D;
  private field: StarField;
  private fieldMs: number;
  private clock: number | null = null;
  private ms = 0;
  private sidereal = 0;
  private moon: MoonPlace = { ra: 0, dec: 0, km: 0 };
  private sun: SkyPlace = { ra: 0, dec: 0 };
  private turn = 0;
  private timer: number | undefined;
  private drawnKey = "";
  private shown = false;
  private stars = 0;
  private disc = 0;
  private draws = 0;
  private moonSeen: MoonDrawn | null = null;
  /** The pointer over the map (CSS pixels of the map) and whether the Moon's card is up. */
  private pointer: { x: number; y: number; pageX: number; pageY: number } | null = null;
  private onMoonNow = false;
  /** What the Moon's card was last told (pointer and Moon), so that it is not rebuilt on every frame. */
  private cardKey = "";
  /** The six star groups' fills for one strength (the look's), made once for it. */
  private fills: string[] = [];
  private fillsFor = NaN;

  constructor(private readonly map: MapLibreMap) {
    this.canvas = document.createElement("canvas");
    this.canvas.id = "sky";
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.hidden = true;
    const container = map.getContainer();
    // First in #map: under the map's canvas and deck.gl's.
    container.insertBefore(this.canvas, container.firstChild);
    const context = this.canvas.getContext("2d");
    if (!context) throw new Error("no 2D canvas for the sky");
    this.context = context;
    this.sample();
    this.fieldMs = this.ms;
    this.field = starField(HYG_STARS, this.ms);
    map.on("render", () => this.draw());
    map.on("resize", () => this.draw(true));
    bus.on("map:look", () => this.draw(true));
    container.addEventListener("pointermove", (event) => this.point(event), { passive: true });
    container.addEventListener("pointerleave", () => {
      this.pointer = null;
      this.hover();
    });
    // A click (or a tap, where there is no hover) on the Moon shows its card too.
    container.addEventListener("click", (event) => this.point(event));
  }

  // ----------------------------------------------------------------- outside

  /** A test's clock (milliseconds since 1970), or null for the real one. */
  setClock(ms: number | null): void {
    this.clock = ms;
    this.sample();
    this.draw(true);
  }

  probe(): SkyProbe {
    const moon = this.moonSeen;
    const under = pointUnder(this.moon, this.sidereal);
    return {
      drawn: this.shown, stars: this.stars, disc: this.disc, ms: this.ms, testClock: this.clock !== null,
      sidereal: this.sidereal,
      moon: moon && this.shown
        ? { x: moon.x, y: moon.y, r: moon.r, clear: moon.clear, lat: under.lat, lon: under.lon, km: this.moon.km }
        : null,
      draws: this.draws,
    };
  }

  // ------------------------------------------------------------------ inside

  /** The sky's moment: the Moon's and the Sun's places and sidereal time, worked out once for it. */
  private sample(): void {
    this.ms = this.clock ?? Date.now();
    this.turn++;
    this.sidereal = gmst(this.ms);
    this.moon = moonAt(this.ms);
    const sun = subsolar(this.ms);
    this.sun = { ra: sun.lon + this.sidereal, dec: sun.lat };
    if (this.field !== undefined && Math.abs(this.ms - this.fieldMs) > PRECESS_AGAIN_MS) {
      this.fieldMs = this.ms;
      this.field = starField(HYG_STARS, this.ms);
    }
  }

  private hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.drawnKey = "";
    this.moonSeen = null;
    this.stars = 0;
    this.canvas.hidden = true;
    window.clearInterval(this.timer);
    this.timer = undefined;
    this.hover();
  }

  /** Draws the sky for the view the map has just drawn, unless nothing changed. */
  private draw(force = false): void {
    const { map } = this;
    const zoom = map.getZoom();
    if (drawnProjection(map) !== "globe" || !(zoom < GLOBE_FLAT_FROM_ZOOM)) {
      this.hide();
      return;
    }
    const width = map.getContainer().clientWidth;
    const height = map.getContainer().clientHeight;
    const centre = map.getCenter();
    const bearing = map.getBearing();
    const ratio = window.devicePixelRatio || 1;
    const look = map.getContainer().dataset.look ?? "";
    const key = `${centre.lng} ${centre.lat} ${zoom} ${bearing} ${width} ${height} ${ratio} ${look} ${this.turn}`;
    if (!force && key === this.drawnKey) return;
    this.drawnKey = key;
    const view = skyView(centre.lng, centre.lat, zoom, bearing, width, height, map.getVerticalFieldOfView(), this.sidereal);
    if (!view || !skyShows(view)) {
      this.hide();
      return;
    }
    if (!this.shown) {
      this.shown = true;
      this.canvas.hidden = false;
      // The sky's time moves on slowly while it is drawn.
      this.timer = window.setInterval(() => {
        this.sample();
        this.draw(true);
      }, SKY_EVERY_MS);
    }
    const across = Math.round(width * ratio), down = Math.round(height * ratio);
    if (this.canvas.width !== across || this.canvas.height !== down) {
      this.canvas.width = across;
      this.canvas.height = down;
    }
    const context = this.context;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    this.disc = view.disc;
    this.stars = this.drawStars(context, view, STAR_STRENGTH[look] ?? 1);
    this.moonSeen = moonDrawn(view, this.moon, this.sun);
    if (this.moonSeen) this.drawMoon(context, this.moonSeen);
    this.draws++;
    this.hover();
  }

  /** Every star in sight round the ball, group by group: one path and one fill a group. */
  private drawStars(context: CanvasRenderingContext2D, view: SkyView, strength: number): number {
    const { xyz, ends } = this.field;
    const { cx, cy, cz, rx, ry, rz, ux, uy, uz, focal, width, height } = view;
    const middleX = width / 2, middleY = height / 2;
    const discSquared = view.disc * view.disc;
    let drawn = 0;
    let from = 0;
    for (let g = 0; g < STAR_GROUPS.length; g++) {
      const group = STAR_GROUPS[g]!;
      const to = ends[g]!;
      const half = group.size / 2;
      context.fillStyle = this.fillsOf(strength)[g]!;
      context.beginPath();
      for (let star = from; star < to; star++) {
        const x = xyz[3 * star]!, y = xyz[3 * star + 1]!, z = xyz[3 * star + 2]!;
        const depth = -(x * cx + y * cy + z * cz);
        if (depth <= 1e-6) continue;
        const scale = focal / depth;
        const dx = scale * (x * rx + y * ry + z * rz);
        const dy = -scale * (x * ux + y * uy + z * uz);
        // Behind the ball (the map hides it anyway), or outside the window: not drawn.
        if (dx * dx + dy * dy < discSquared) continue;
        const px = middleX + dx, py = middleY + dy;
        if (px < -half || py < -half || px > width + half || py > height + half) continue;
        if (group.round) {
          context.moveTo(px + half, py);
          context.arc(px, py, half, 0, 2 * Math.PI);
        } else {
          context.rect(px - half, py - half, group.size, group.size);
        }
        drawn++;
      }
      context.fill();
      from = to;
    }
    return drawn;
  }

  /**
   * The Moon: a grey disc, its side towards the Sun lit. The lit part is the
   * half disc towards the Sun and, between it and the dark, the half ellipse
   * of the line between day and night, as wide as the cosine of the angle
   * Sun - Moon - camera.
   */
  private drawMoon(context: CanvasRenderingContext2D, moon: MoonDrawn): void {
    context.save();
    context.translate(moon.x, moon.y);
    context.rotate(moon.sunAngle);
    context.fillStyle = MOON_DARK;
    context.beginPath();
    context.arc(0, 0, moon.r, 0, 2 * Math.PI);
    context.fill();
    context.fillStyle = MOON_LIT;
    context.beginPath();
    context.arc(0, 0, moon.r, -Math.PI / 2, Math.PI / 2);
    const terminator = moon.r * Math.abs(moon.lit);
    if (moon.lit >= 0) context.ellipse(0, 0, terminator, moon.r, 0, Math.PI / 2, 3 * Math.PI / 2);
    else context.ellipse(0, 0, terminator, moon.r, 0, Math.PI / 2, -Math.PI / 2, true);
    context.fill();
    context.restore();
  }

  /** The star groups' fill colours for a strength (worked out again only when the look changes it). */
  private fillsOf(strength: number): string[] {
    if (strength !== this.fillsFor) {
      this.fillsFor = strength;
      this.fills = STAR_GROUPS.map((group) => `rgba(${STAR_RGB}, ${(group.alpha * strength).toFixed(3)})`);
    }
    return this.fills;
  }

  private point(event: MouseEvent): void {
    // No sky (the flat map, or zoomed in): nothing to point at, nothing worked out.
    if (!this.shown) {
      if (this.pointer !== null) {
        this.pointer = null;
        this.hover();
      }
      return;
    }
    const corner = this.map.getContainer().getBoundingClientRect();
    this.pointer = { x: event.clientX - corner.left, y: event.clientY - corner.top, pageX: event.clientX, pageY: event.clientY };
    this.hover();
  }

  /**
   * The Moon's card: up while the pointer is on the Moon as drawn (and it is
   * not behind the ball). Told again only when the pointer moved or the sky's
   * time moved on, not on every frame while the Moon slides under a resting
   * pointer (the card measures itself each time it is told).
   */
  private hover(): void {
    const on = this.shown && this.pointer !== null && onMoon(this.moonSeen, this.pointer.x, this.pointer.y);
    if (!on) {
      if (this.onMoonNow) {
        this.onMoonNow = false;
        this.cardKey = "";
        bus.emit("moon:hover", null);
      }
      return;
    }
    const key = `${this.pointer!.pageX} ${this.pointer!.pageY} ${this.turn}`;
    if (this.onMoonNow && key === this.cardKey) return;
    this.onMoonNow = true;
    this.cardKey = key;
    const under = pointUnder(this.moon, this.sidereal);
    bus.emit("moon:hover", {
      x: this.pointer!.pageX, y: this.pointer!.pageY, lat: under.lat, lon: under.lon, km: this.moon.km,
    });
  }
}
