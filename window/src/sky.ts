// The globe's sky (docs/ARCHITECTURE.md, "Sky and spin"): the bright stars at
// their true places, turning with the earth, and the Sun in its true direction
// at the Moon's scale (a pale disc with a soft glow, seen just off the ball's
// edge when the view looks at the night side). Shown on the ball only; the
// flat map is as before. The Moon has a canvas of its own (moon.ts and
// moongl.ts, "The Moon"), in true depth against the earth; this one keeps the
// sky's clock for it, and draws it here only where WebGL2 cannot (a plain grey
// sphere lit from the Sun's side, behind the earth).
//
// One 2D canvas (#sky), the first thing in #map: under the map's own canvas
// (whose ball hides whatever lies behind it, and whose air glows over it) and
// under deck.gl's (ships, planes, labels), so the sky is never drawn over the
// earth, over anything the app tracks, or over a panel. It takes no pointer:
// the Moon's and the Sun's cards come from the map's pointer, worked out here.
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
import { moonCentre, moonSeen } from "./moonlogic";
import {
  gmst, moonAt, moonDrawn, pointedBody, pointUnder, skyShows, skyView, STAR_GROUPS, starField, SUN_GLOW_RADII, sunAt, sunDrawn,
} from "./skylogic";
import type { BodyDrawn, MoonDrawn, MoonPlace, SkyView, StarField, SunPlace } from "./skylogic";

/** The sky's time moves on this often (the stars drift 0.08 degree in 20 seconds: well under a pixel at world zoom). */
const SKY_EVERY_MS = 20_000;
/** The stars' places are brought to the date again after this long (precession: 0.004 degree a month). */
const PRECESS_AGAIN_MS = 30 * 86_400_000;
/** The stars' colour: a cool white. */
const STAR_RGB = "236, 241, 255";
/** On the light looks the space round the ball is a lighter navy: the stars a little fainter there. */
const STAR_STRENGTH: Readonly<Record<string, number>> = { light: 0.7, neon: 0.8, terrain: 0.8, seabed: 0.8 };
/** The Moon: its lit side and its dark side. */
const MOON_LIT = "#b8b8b3";
const MOON_DARK = "#34363b";
/** The Sun: a pale yellow-white disc, and its soft glow (strongest at its edge, gone at SUN_GLOW_RADII). */
const SUN_DISC = "#fff4d6";
const SUN_GLOW_RGB = "255, 232, 176";
/** How strong the glow is at the Sun's edge, by look: weaker on the lighter spaces round the ball. */
const SUN_GLOW_STRENGTH: Readonly<Record<string, number>> = { light: 0.18, neon: 0.26, terrain: 0.26, seabed: 0.26 };
const SUN_GLOW_ALPHA = 0.34;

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
  /**
   * The Moon: where it is (CSS pixels of the map), whether it is in front of the earth, whether it can be pointed
   * at, and the point under it.
   */
  moon: { x: number; y: number; r: number; inFront: boolean; pointable: boolean; lat: number; lon: number; km: number } | null;
  /** The Sun, the same way (drawn at the Moon's scale; its glow reaches 3 of its radii). */
  sun: { x: number; y: number; r: number; clear: boolean; lat: number; lon: number; km: number } | null;
  /** The sky has been drawn this many times since the page opened. */
  draws: number;
}

/** The sky's moment: what the Moon's canvas is drawn for (one clock for both). */
export interface SkyMoment {
  ms: number;
  sidereal: number;
  moon: MoonPlace;
  sun: SunPlace;
}

/** What the sky asks of the Moon drawn on its own canvas (moon.ts). */
export interface SkyMoon {
  /** WebGL2 works: the Moon is drawn in true depth on its canvas, and not here. */
  drawsItself(): boolean;
  /** Its close-up is open: no card. */
  inspecting(): boolean;
  /** Drawn in the window now. */
  drawn(): boolean;
  /** What the ray through a point of the map meets first: the Moon only where it can be pointed at. */
  pointedAt(x: number, y: number): "moon" | "earth" | "space";
  /** It can be pointed at somewhere (strong enough, and not hidden behind the earth). */
  pointable(): boolean;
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
  private sun: SunPlace = { ra: 0, dec: 0, km: 0 };
  private turn = 0;
  private timer: number | undefined;
  private drawnKey = "";
  private shown = false;
  private stars = 0;
  private disc = 0;
  private draws = 0;
  private moonSeen: MoonDrawn | null = null;
  private sunSeen: BodyDrawn | null = null;
  private view: SkyView | null = null;
  /** The Moon on its own canvas, once it is made (main.ts), and who hears of each new moment. */
  private moon3d: SkyMoon | null = null;
  private readonly heard: (() => void)[] = [];
  /** The pointer over the map (CSS pixels of the map) and which card is up: the Moon's, the Sun's or none. */
  private pointer: { x: number; y: number; pageX: number; pageY: number } | null = null;
  private cardOf: "moon" | "sun" | null = null;
  /** What the card was last told (pointer and time), so that it is not rebuilt on every frame. */
  private cardKey = "";
  /** The Sun's glow for one strength (the look's): a gradient one Sun radius to the unit, made once for it. */
  private glow: CanvasGradient | null = null;
  private glowFor = NaN;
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
    // A click (or a tap, where there is no hover) on the Moon or the Sun shows its card too.
    container.addEventListener("click", (event) => this.point(event));
  }

  // ----------------------------------------------------------------- outside

  /** A test's clock (milliseconds since 1970), or null for the real one. */
  setClock(ms: number | null): void {
    this.clock = ms;
    this.sample();
    this.draw(true);
  }

  /** The Moon drawn on its own canvas (moon.ts): asked whether to draw the flat one, and what the pointer is on. */
  setMoon(moon: SkyMoon): void {
    this.moon3d = moon;
    this.draw(true);
  }

  /** The sky's moment now. */
  moment(): SkyMoment {
    return { ms: this.ms, sidereal: this.sidereal, moon: this.moon, sun: this.sun };
  }

  /** Called with each new moment (every 20 seconds while the ball is drawn, and when a test sets the clock). */
  onMoment(heard: () => void): void {
    this.heard.push(heard);
  }

  /** Draws again (the Moon's canvas was lost or came back: the flat Moon goes or comes). */
  redraw(): void {
    this.draw(true);
  }

  /** The card is worked out again (the Moon faded, came back, or its close-up opened or closed). */
  refreshHover(): void {
    this.cardKey = "";
    this.hover();
  }

  probe(): SkyProbe {
    const moon = this.moonSeen, sun = this.sunSeen;
    const under = pointUnder(this.moon, this.sidereal);
    const underSun = pointUnder(this.sun, this.sidereal);
    const inFront = this.view ? moonSeen(this.view, moonCentre(this.moon)).inFront : false;
    const pointable = this.moon3d?.drawsItself() ? this.moon3d.pointable() : moon?.clear ?? false;
    return {
      drawn: this.shown, stars: this.stars, disc: this.disc, ms: this.ms, testClock: this.clock !== null,
      sidereal: this.sidereal,
      moon: moon && this.shown
        ? { x: moon.x, y: moon.y, r: moon.r, inFront, pointable, lat: under.lat, lon: under.lon, km: this.moon.km }
        : null,
      sun: sun && this.shown
        ? { x: sun.x, y: sun.y, r: sun.r, clear: sun.clear, lat: underSun.lat, lon: underSun.lon, km: this.sun.km }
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
    this.sun = sunAt(this.ms);
    if (this.field !== undefined && Math.abs(this.ms - this.fieldMs) > PRECESS_AGAIN_MS) {
      this.fieldMs = this.ms;
      this.field = starField(HYG_STARS, this.ms);
    }
    for (const heard of this.heard ?? []) heard();
  }

  /** The sky's time moves on slowly while the ball is drawn (also where the earth fills the window: the Moon may show). */
  private startClock(): void {
    if (this.timer !== undefined) return;
    this.timer = window.setInterval(() => {
      this.sample();
      this.draw(true);
    }, SKY_EVERY_MS);
  }

  private stopClock(): void {
    window.clearInterval(this.timer);
    this.timer = undefined;
  }

  private hide(): void {
    if (!this.shown) return;
    this.shown = false;
    this.drawnKey = "";
    this.moonSeen = null;
    this.sunSeen = null;
    this.stars = 0;
    this.canvas.hidden = true;
    this.hover();
  }

  /** Draws the sky for the view the map has just drawn, unless nothing changed. */
  private draw(force = false): void {
    const { map } = this;
    const zoom = map.getZoom();
    if (drawnProjection(map) !== "globe" || !(zoom < GLOBE_FLAT_FROM_ZOOM)) {
      this.view = null;
      this.hide();
      this.stopClock();
      return;
    }
    this.startClock();
    const width = map.getContainer().clientWidth;
    const height = map.getContainer().clientHeight;
    const centre = map.getCenter();
    const bearing = map.getBearing();
    const ratio = window.devicePixelRatio || 1;
    const look = map.getContainer().dataset.look ?? "";
    const flatMoon = !(this.moon3d?.drawsItself() ?? false);
    const key = `${centre.lng} ${centre.lat} ${zoom} ${bearing} ${width} ${height} ${ratio} ${look} ${this.turn} ${flatMoon}`;
    if (!force && key === this.drawnKey) return;
    this.drawnKey = key;
    const view = skyView(centre.lng, centre.lat, zoom, bearing, width, height, map.getVerticalFieldOfView(), this.sidereal);
    this.view = view;
    if (!view || !skyShows(view)) {
      this.hide();
      return;
    }
    if (!this.shown) {
      this.shown = true;
      this.canvas.hidden = false;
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
    // The Sun after the stars and before the Moon, which may pass in front of it.
    this.sunSeen = sunDrawn(view, this.sun);
    if (this.sunSeen) this.drawSun(context, this.sunSeen, SUN_GLOW_STRENGTH[look] ?? SUN_GLOW_ALPHA, width, height);
    this.moonSeen = moonDrawn(view, this.moon, this.sun);
    // Where WebGL2 works the Moon is drawn on its own canvas, in true depth (moon.ts).
    if (this.moonSeen && flatMoon) this.drawMoon(context, this.moonSeen);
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

  /**
   * The Sun: its soft glow, then its pale disc. Nothing of it is drawn on the
   * ball's disc (the map's ball would hide it anyway): it is cut to the
   * window outside that disc. The glow is one gradient made for a Sun of
   * radius 1, scaled to the Sun's radius, so it is made again only when the
   * look changes, not when the Sun's size does.
   */
  private drawSun(context: CanvasRenderingContext2D, sun: BodyDrawn, strength: number, width: number, height: number): void {
    if (strength !== this.glowFor || !this.glow) {
      this.glowFor = strength;
      const glow = context.createRadialGradient(0, 0, 0, 0, 0, SUN_GLOW_RADII);
      glow.addColorStop(0, `rgba(${SUN_GLOW_RGB}, ${strength.toFixed(3)})`);
      glow.addColorStop(1 / SUN_GLOW_RADII, `rgba(${SUN_GLOW_RGB}, ${strength.toFixed(3)})`);
      glow.addColorStop(1.6 / SUN_GLOW_RADII, `rgba(${SUN_GLOW_RGB}, ${(strength * 0.3).toFixed(3)})`);
      glow.addColorStop(1, `rgba(${SUN_GLOW_RGB}, 0)`);
      this.glow = glow;
    }
    context.save();
    context.beginPath();
    context.rect(0, 0, width, height);
    context.arc(sun.ballX, sun.ballY, sun.disc, 0, 2 * Math.PI);
    context.clip("evenodd");
    context.translate(sun.x, sun.y);
    context.scale(sun.r, sun.r);
    context.fillStyle = this.glow;
    context.beginPath();
    context.arc(0, 0, SUN_GLOW_RADII, 0, 2 * Math.PI);
    context.fill();
    context.fillStyle = SUN_DISC;
    context.beginPath();
    context.arc(0, 0, 1, 0, 2 * Math.PI);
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
    // No sky and no Moon (the flat map, or zoomed in): nothing to point at, nothing worked out.
    if (!this.shown && !this.moon3d?.drawn()) {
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
   * The Moon's or the Sun's card: up while the pointer is on it as drawn
   * (`pointedBody`). Where the Moon has its own canvas, what the ray through
   * the pointer meets first decides (the Moon in front of the earth too, the
   * Sun only where the ray reaches space); else the Moon first, off the ball.
   * None while the Moon's close-up is open. Told again only when the pointer
   * moved or the sky's time moved on, not on every frame while it slides
   * under a resting pointer (the card measures itself each time it is told).
   */
  private hover(): void {
    const moon3d = this.moon3d;
    const live = this.shown || (moon3d?.drawn() ?? false);
    const pointer = live && !moon3d?.inspecting() ? this.pointer : null;
    const ray = pointer !== null && moon3d?.drawsItself() ? moon3d.pointedAt(pointer.x, pointer.y) : undefined;
    const body = pointer === null ? null : pointedBody(this.moonSeen, this.sunSeen, pointer.x, pointer.y, 3, ray);
    if (body === null || pointer === null) {
      if (this.cardOf !== null) {
        this.cardOf = null;
        this.cardKey = "";
        bus.emit("sky:hover", null);
      }
      return;
    }
    const key = `${body} ${pointer.pageX} ${pointer.pageY} ${this.turn}`;
    if (this.cardOf === body && key === this.cardKey) return;
    this.cardOf = body;
    this.cardKey = key;
    const place = body === "moon" ? this.moon : this.sun;
    const under = pointUnder(place, this.sidereal);
    bus.emit("sky:hover", {
      body, x: pointer.pageX, y: pointer.pageY, lat: under.lat, lon: under.lon, km: place.km,
      closer: body === "moon" && ray !== undefined,
    });
  }
}
