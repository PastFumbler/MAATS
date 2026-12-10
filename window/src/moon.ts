// The Moon in true depth, and its close-up (docs/ARCHITECTURE.md, "The Moon"
// and "Looking at the Moon"). The Moon is drawn on its own WebGL2 canvas
// (moongl.ts), over the map and deck.gl's ships and labels, under every
// panel: in front of the earth where it is nearer than the earth, cut by the
// earth's edge where it is behind. The sky (sky.ts) keeps the clock; this
// draws with the map's own frames.
//
// - It fades (moonlogic.ts `moonOpacity`): before the camera reaches it on
//   the way in, while it would hide the middle of the view, and while the
//   globe moves (a drag, a fling, Spin's turning, a zoom, a flight) where it
//   lies over the earth's disc, back 0.6 s after the globe rests. The shown
//   strength eases to the target (at once with less motion asked for).
// - The pointer: a Moon strong enough (0.5) is pointed at wherever it is the
//   front-most thing (the sky's card says "Click to look closer"); the ships,
//   planes and countries under it then have no card. A click on it (the
//   pointer moved under 4 pixels since the press) opens the close-up; the
//   click goes no further (no ship chosen, no double-click zoom).
// - The close-up: the map flies to the point under the Moon and the camera
//   stops beyond it, the Moon half the window's height across; the map's own
//   handlers are off, and #moon takes the pointer: a drag turns the Moon
//   itself (the light stays the true Sun's), the wheel or a pinch or + and -
//   bring the camera nearer or farther, the arrows turn it, Home undoes the
//   turn. The note at the bottom says what is seen, with "Turn to the side we
//   see from Earth" and "Back to Earth". Esc, a click on the earth or "Back
//   to Earth" go back to the view it was opened from; any move of the map it
//   did not make, a ship or plane chosen, the flat map or WebGL lost close it
//   where the map is.
//
// No WebGL2: the sky draws the flat grey Moon behind the earth as before;
// there is no close-up.

import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import type { Fleet } from "./fleet";
import { GLOBE_FLAT_FROM_ZOOM } from "./globelogic";
import { drawnProjection } from "./map";
import { MoonGL } from "./moongl";
import type { MoonPicture } from "./moongl";
import {
  blendTurn, bodyAxes, cameraAt, clampGap, closeUpWords, dragTurn, easeOpacity, framesTooSlow, gapForMoonShare, gapForZoom,
  IDENTITY, isClick, keyTurn, MOON_RADIUS, moonAxes, moonCentre, moonInWindow, moonOpacity, moonSeen, NEAR_SIDE_TURN,
  nearSideFaces, OPEN_SHARE, overEarthShare, pointedAt, POINTABLE_FROM, REST_MS, SLOW_FRAMES, turnAngle,
  wantsSharpMap, zoomForMoonGap,
} from "./moonlogic";
import type { Mat3, MoonFade, MoonSeen, Pointed, Vec } from "./moonlogic";
import type { Sky, SkyMoon } from "./sky";
import { pointUnder, skyView, unitOf } from "./skylogic";
import type { SkyView } from "./skylogic";
import { spinning } from "./spin";

/** The flight into the close-up and back (MapLibre jumps instead when less motion is asked for). */
const FLY_MS = 1200;
/** The half turn of "Turn to the side we see from Earth", and Home's way back. */
const TURN_MS = 700;
/** The light on the dark side: in the sky, and in the close-up (where the far side is often in the dark). */
const FILL_SKY = 0.11;
const FILL_CLOSE = 0.25;
/** The wheel: how much one pixel of scrolling changes the gap (as a power of e). */
const WHEEL_STEP = 0.0015;
/** + and -: the gap shrinks or grows by this much a key. */
const KEY_GAP = 1.25;
/** A click this soon after the close-up opened is the rest of the click that opened it (a double-click). */
const OPEN_CLICK_MS = 500;
/** Frames this close together are one movement (the slow-PC watch counts only those). */
const FRAME_GAP_MOST_MS = 250;

const HANDLERS = ["dragPan", "scrollZoom", "boxZoom", "dragRotate", "keyboard", "doubleClickZoom", "touchZoomRotate"] as const;
type HandlerName = typeof HANDLERS[number];

/** What the Moon is and does, for the tests and the console (window.__maats.moon()). */
export interface MoonProbe {
  mode: "sky" | "inspect";
  /** Drawn on its own canvas (WebGL2 works); false: the flat Moon of the sky, behind the earth. */
  webgl: boolean;
  /** The colour map drawn ("none": grey), and whether the relief is in. */
  texture: MoonPicture; relief: boolean;
  /** The canvas shows (the Moon is in the window and not faded out). */
  drawn: boolean;
  /** Its middle and radius in the window (CSS pixels of the map); whether it is in front of the earth. */
  x: number; y: number; r: number; inFront: boolean;
  /** The point on the earth under it (degrees), where the close-up centres the map. */
  lat: number; lon: number;
  /** The strength shown, the one it eases towards, and the three rules behind that. */
  opacity: number; target: number; fade: MoonFade | null;
  /** It can be pointed at and clicked. */
  pointable: boolean;
  /** The close-up: the camera's gap beyond the Moon (earth radii), the user's turn (degrees), the side facing it. */
  gap: number; turn: number; nearSide: boolean;
  /** A slow PC: drawn at 1x pixels with the 2K map. */
  slow: boolean;
  /** Frames drawn since the page opened. */
  draws: number;
}

interface Saved {
  center: [number, number];
  zoom: number;
  bearing: number;
  handlers: Record<HandlerName, boolean>;
  /** What the camera followed when the close-up opened (it is let go meanwhile, and follows again after). */
  followed: string | null;
}

interface Camera { lng: number; lat: number; zoom: number; bearing: number; }

let current: Moon | null = null;

/** Esc (ui/shortcuts.ts): closes the Moon's close-up and goes back to the view it was opened from. True if it did. */
export function moonEscape(): boolean {
  return current?.leave("back") ?? false;
}

export class Moon implements SkyMoon {
  private readonly gl: MoonGL;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly container: HTMLElement;
  private mode: "sky" | "inspect" = "sky";
  private centre: Vec = [2.5, 0, 0];
  private axes: Mat3 = IDENTITY;
  private sun: Vec = [1, 0, 0];
  private sidereal = 0;
  private under = { lon: 0, lat: 0 };
  private view: SkyView | null = null;
  private seen: MoonSeen | null = null;
  private fade: MoonFade | null = null;
  private opacity = 0;
  private target = 0;
  private canPoint = false;
  private movedAt = 0;
  /** One frame when the globe's rest is over (the wait is a timer, not a frame each refresh). */
  private restTimer = 0;
  private paintedAt = 0;
  private frame = 0;
  private draws = 0;
  /** The user's turn of the Moon in the close-up (in its own frame), and a turn under way (the button, Home). */
  private turn: Mat3 = IDENTITY;
  private turning: { from: Mat3; to: Mat3; at: number } | null = null;
  private gap = 0.6;
  private saved: Saved | null = null;
  /** When the close-up opened: a second click just after (a double-click) does not close it again. */
  private openedAt = 0;
  /** The sky moved on during the flight in: the camera is put on the point under the Moon again as it ends. */
  private recentre = false;
  /** True while the close-up moves the map itself; the camera as it last left it (a resize is no move). */
  private ours = false;
  private ourCamera: Camera | null = null;
  /** Where the last press on the map was (page pixels): a click counts only if the pointer moved under 4 pixels. */
  private press: { x: number; y: number } | null = null;
  /** The pointers on the close-up: where each was pressed and where it is now; the pinch's start. */
  private readonly pointers = new Map<number, { fromX: number; fromY: number; x: number; y: number }>();
  private pinch: { distance: number; gap: number } | null = null;
  private pinched = false;
  /** The slow-PC watch over the close-up's first frames. */
  private readonly gaps: number[] = [];
  private lastInspectPaint = 0;
  private slow = false;
  private readonly note: HTMLElement | null;
  private readonly noteWords: HTMLElement | null;
  private readonly sideButton: HTMLButtonElement | null;
  private nearSideShown: boolean | null = null;

  constructor(private readonly map: MapLibreMap, private readonly fleet: Fleet, private readonly sky: Sky) {
    current = this;
    this.container = map.getContainer();
    this.gl = new MoonGL(() => this.changed());
    const canvas = this.gl.canvas;
    // In MapLibre's top left corner, just after deck.gl's box: over the ships and labels, under every panel.
    const overlay = fleet.overlayElement;
    if (overlay) overlay.after(canvas);
    else this.container.append(canvas);
    this.note = document.getElementById("moon-note");
    this.noteWords = document.getElementById("moon-note-words");
    this.sideButton = document.getElementById("moon-near-side") as HTMLButtonElement | null;
    this.sideButton?.addEventListener("click", () => this.turnTo(this.nearSideFacing() ? IDENTITY : NEAR_SIDE_TURN));
    document.getElementById("moon-back")?.addEventListener("click", () => this.leave("back"));

    this.takeMoment();
    sky.onMoment(() => this.takeMoment());
    sky.setMoon(this);
    fleet.setCover((x, y) => this.covers(x, y));
    if (this.gl.ok) {
      this.gl.want("2k");
      this.gl.want("relief");
    }

    map.on("render", () => this.paint());
    map.on("resize", () => {
      if (this.mode === "inspect") this.applyGap();
      this.paint();
    });
    map.on("movestart", () => this.onMoveStart());
    map.on("moveend", () => {
      if (this.mode !== "inspect" || !this.recentre || this.map.isMoving()) return;
      this.recentre = false;
      this.applyGap();
    });
    map.on("move", () => { if (this.mode === "inspect") this.ourCamera = this.cameraNow(); });
    bus.on("fleet:select", (selection) => { if (selection) this.leave("quiet"); });
    bus.on("projection:set", (projection) => { if (projection !== "globe") this.leave("quiet"); });
    this.calm.addEventListener("change", () => this.schedule());

    // The pointer over the map: the cursor shows a hand on a Moon that can be clicked.
    this.container.addEventListener("pointermove", (event) => this.onPointerMove(event), { passive: true });
    this.container.addEventListener("pointerleave", () => this.setUnder(false));
    // Clicks are caught before the map, deck.gl or the sky see them.
    this.container.addEventListener("pointerdown", (event) => { this.press = { x: event.clientX, y: event.clientY }; },
      { capture: true, passive: true });
    this.container.addEventListener("click", (event) => this.onClick(event), { capture: true });
    this.container.addEventListener("dblclick", (event) => this.onDoubleClick(event), { capture: true });
    // The close-up's own pointer, wheel and keys.
    canvas.addEventListener("pointerdown", (event) => this.onGrab(event));
    canvas.addEventListener("pointermove", (event) => this.onDrag(event));
    canvas.addEventListener("pointerup", (event) => this.onLetGo(event));
    canvas.addEventListener("pointercancel", (event) => this.onLetGo(event));
    canvas.addEventListener("wheel", (event) => this.onWheel(event), { passive: false });
    document.addEventListener("keydown", (event) => this.onKey(event), { capture: true });
  }

  // ----------------------------------------------------------------- outside

  probe(): MoonProbe {
    const seen = this.seen;
    return {
      mode: this.mode, webgl: this.gl.ok, texture: this.gl.picture, relief: this.gl.relief, drawn: this.drawn(),
      x: seen?.x ?? 0, y: seen?.y ?? 0, r: seen?.r ?? 0, inFront: seen?.inFront ?? false,
      lat: this.under.lat, lon: this.under.lon,
      opacity: this.opacity, target: this.target, fade: this.fade, pointable: this.canPoint,
      gap: this.gap, turn: turnAngle(this.turn, IDENTITY), nearSide: this.nearSideFacing(),
      slow: this.slow, draws: this.draws,
    };
  }

  drawsItself(): boolean {
    return this.gl.ok;
  }

  inspecting(): boolean {
    return this.mode === "inspect";
  }

  drawn(): boolean {
    return this.gl.ok && this.gl.shown;
  }

  pointable(): boolean {
    return this.canPoint;
  }

  /** What the ray through a point of the map (CSS pixels) meets first; the Moon only where it can be pointed at. */
  pointedAt(x: number, y: number): Pointed {
    if (!this.view) return "space";
    return pointedAt(this.view, this.centre, x, y, this.canPoint);
  }

  /** The Moon is what the pointer is on at a point of the map (fleet.ts gives nothing under it a card). */
  covers(x: number, y: number): boolean {
    return this.mode === "sky" && this.canPoint && this.pointedAt(x, y) === "moon";
  }

  /**
   * Closes the close-up: "back" flies back to the view it was opened from (Esc, a click on the earth, the button);
   * "quiet" leaves the map where it is (something else moved it). The map's handlers are as they were. True if open.
   */
  leave(how: "back" | "quiet"): boolean {
    if (this.mode !== "inspect") return false;
    this.mode = "sky";
    this.pointers.clear();
    this.pinch = null;
    this.turning = null;
    const saved = this.saved;
    this.saved = null;
    const map = this.map;
    if (saved) {
      // As they were; while the camera follows something the wheel and a pinch zoom round the middle (fleet.ts).
      const around = this.fleet.following ? { around: "center" as const } : undefined;
      for (const name of HANDLERS) {
        if (!saved.handlers[name]) continue;
        if (name === "scrollZoom") map.scrollZoom.enable(around);
        else if (name === "touchZoomRotate") map.touchZoomRotate.enable(around);
        else map[name].enable();
      }
      // (So that fleet.ts switches them round the middle again once the camera follows again.)
      this.fleet.zoomHandlersReset(around !== undefined);
    }
    const canvas = this.gl.canvas;
    canvas.classList.remove("is-inspecting", "is-grabbing");
    delete this.container.dataset.moon;
    if (this.note) {
      // The keyboard goes back to the map from the note or from the close-up's own canvas (a press there puts it on it).
      const hadKeys = this.note.contains(document.activeElement) || document.activeElement === canvas;
      this.note.hidden = true;
      if (hadKeys) map.getCanvas().focus();
    }
    this.nearSideShown = null;
    this.turn = IDENTITY;
    this.recentre = false;
    bus.emit("moon:inspect", { on: false });
    if (how === "back" && saved) {
      // The flight in ends first (its end, should it still be under way, comes now and not in the middle of the flight
      // back), so that the camera follows again only once the flight back is over.
      map.stop();
      const followed = saved.followed;
      if (followed !== null) {
        // (Told before the flight: with less motion asked for MapLibre jumps, and the move ends at once.)
        void map.once("moveend", () => {
          if (this.fleet.selectedId === followed && !this.fleet.following) this.fleet.followAgain();
        });
      }
      this.ours = true;
      try {
        map.easeTo({ center: saved.center, zoom: saved.zoom, bearing: saved.bearing, duration: FLY_MS });
      } finally {
        this.ours = false;
      }
    }
    this.sky.refreshHover();
    this.paint();
    return true;
  }

  // ------------------------------------------------------------------ inside

  /** The sky's new moment: where the Moon and the Sun are; the close-up stays on the point under the Moon. */
  private takeMoment(): void {
    const moment = this.sky.moment();
    this.sidereal = moment.sidereal;
    this.centre = moonCentre(moment.moon);
    this.axes = moonAxes(this.centre);
    this.sun = unitOf(moment.sun.ra, moment.sun.dec);
    this.under = pointUnder(moment.moon, moment.sidereal);
    if (this.mode === "inspect") {
      if (this.map.isMoving()) this.recentre = true;
      else this.applyGap();
    }
    this.schedule();
  }

  /** A picture came in, or WebGL was lost or came back. */
  private changed(): void {
    if (!this.gl.ok) {
      this.leave("quiet");
      this.setPointable(false);
    } else {
      this.gl.want("2k");
      this.gl.want("relief");
    }
    this.sky.redraw();
    this.schedule();
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }

  private cameraNow(): Camera {
    const { lng, lat } = this.map.getCenter();
    return { lng, lat, zoom: this.map.getZoom(), bearing: this.map.getBearing() };
  }

  /** Works out the view, the fade and the pointer's rules, and draws the Moon for the frame the map draws. */
  private paint(): void {
    const now = performance.now();
    const ms = this.paintedAt ? Math.min(100, now - this.paintedAt) : 16;
    this.paintedAt = now;
    const map = this.map;
    const zoom = map.getZoom();
    if (drawnProjection(map) !== "globe" || !(zoom < GLOBE_FLAT_FROM_ZOOM)) {
      this.leave("quiet");
      this.view = null;
      this.seen = null;
      this.opacity = 0;
      this.target = 0;
      this.gl.hide();
      this.setPointable(false);
      return;
    }
    const width = this.container.clientWidth, height = this.container.clientHeight;
    const middle = map.getCenter();
    const view = skyView(middle.lng, middle.lat, zoom, map.getBearing(), width, height, map.getVerticalFieldOfView(),
      this.sidereal);
    if (!view) {
      this.gl.hide();
      this.setPointable(false);
      return;
    }
    this.view = view;
    const seen = moonSeen(view, this.centre);
    this.seen = seen;
    if (map.isMoving() || spinning()) this.movedAt = now;
    const held = this.movedAt > 0 && now - this.movedAt < REST_MS;
    this.fade = moonOpacity(view, seen, held);
    const inspecting = this.mode === "inspect";
    this.target = inspecting ? 1 : this.fade.opacity;
    // Eased, but never stronger than the near fade allows (a quick zoom in must not flash a huge Moon at the camera).
    this.opacity = inspecting ? 1 : Math.min(this.fade.near, easeOpacity(this.opacity, this.target, ms, this.calm.matches));
    if (this.turning) {
      const share = this.calm.matches ? 1 : Math.min(1, (now - this.turning.at) / TURN_MS);
      const eased = share * share * (3 - 2 * share);
      this.turn = blendTurn(this.turning.from, this.turning.to, eased);
      if (share >= 1) this.turning = null;
    }
    // On while the strength eases or a turn is under way; the globe's rest is awaited with a timer (the map's own moves
    // and Spin's steps draw frames anyway).
    if (this.opacity !== this.target || this.turning) this.schedule();
    if (held) this.awaitRest(now);
    if (inspecting) this.sayWhichSide();
    const gl = this.gl;
    // Nothing to draw: out of the window, faded out, or wholly behind the earth's disc.
    const hidden = !seen.inFront && overEarthShare(view, seen) >= 0.999;
    if (!gl.ok || !moonInWindow(view, seen) || this.opacity <= 0.002 || hidden) {
      gl.hide();
      this.setPointable(false);
      return;
    }
    if (wantsSharpMap(inspecting, seen.r, gl.maxTexture, gl.isPlain)) gl.want("4k");
    const reach = seen.r * 1.3 + 4;
    gl.draw({
      view, centre: this.centre, radius: MOON_RADIUS, body: bodyAxes(this.axes, this.turn), sun: this.sun,
      opacity: this.opacity, fill: inspecting ? FILL_CLOSE : FILL_SKY, ratio: window.devicePixelRatio || 1,
      box: { left: seen.x - reach, top: seen.y - reach, right: seen.x + reach, bottom: seen.y + reach },
    });
    this.draws++;
    if (inspecting) this.watchFrames(now);
    // It can be pointed at where it is strong enough (and, being drawn, not wholly behind the earth's disc).
    this.setPointable(!inspecting && this.opacity >= POINTABLE_FROM);
  }

  /** One frame when the globe has rested REST_MS (again later, should it have moved meanwhile). */
  private awaitRest(now: number): void {
    window.clearTimeout(this.restTimer);
    this.restTimer = window.setTimeout(() => {
      this.restTimer = 0;
      this.schedule();
    }, Math.max(0, REST_MS - (now - this.movedAt)) + 1);
  }

  private setPointable(can: boolean): void {
    if (can === this.canPoint) return;
    this.canPoint = can;
    if (!can) this.setUnder(false);
    this.sky.refreshHover();
  }

  /** The slow-PC watch: the close-up's first frames of movement; too slow, 1x pixels and the 2K map. */
  private watchFrames(now: number): void {
    const gap = now - this.lastInspectPaint;
    this.lastInspectPaint = now;
    if (this.slow || this.gaps.length >= SLOW_FRAMES || gap > FRAME_GAP_MOST_MS) return;
    this.gaps.push(gap);
    if (!framesTooSlow(this.gaps)) return;
    this.slow = true;
    this.gl.makePlain();
    console.info("moon: drawn at 1x pixels with the smaller map from now on: the close-up was drawn too slowly");
  }

  /** The words over the close-up and the button's, when the side facing the camera changes. */
  private sayWhichSide(): void {
    const near = this.nearSideFacing();
    if (near === this.nearSideShown) return;
    this.nearSideShown = near;
    if (this.noteWords) {
      this.noteWords.textContent = `${closeUpWords(near)} · Drag to turn · Scroll to zoom · Esc or click the earth to go back`;
    }
    if (this.sideButton) this.sideButton.textContent = near ? "Turn to the far side" : "Turn to the side we see from Earth";
  }

  private nearSideFacing(): boolean {
    if (!this.view) return false;
    return nearSideFaces(bodyAxes(this.axes, this.turn), this.centre, cameraAt(this.view));
  }

  // ------------------------------------------------------------- the pointer

  private local(event: MouseEvent): { x: number; y: number } {
    const corner = this.container.getBoundingClientRect();
    return { x: event.clientX - corner.left, y: event.clientY - corner.top };
  }

  private onPointerMove(event: PointerEvent): void {
    if (this.mode !== "sky") return;
    const at = this.local(event);
    this.setUnder(this.covers(at.x, at.y));
  }

  private setUnder(under: boolean): void {
    if (this.mode !== "sky") return;
    // The sharp map is asked for as the pointer comes onto the Moon, so that it is in before a click (its upload would
    // hold up the flight in).
    if (under && this.seen) {
      const gl = this.gl;
      if (wantsSharpMap(true, this.seen.r, gl.maxTexture, gl.isPlain)) gl.want("4k");
    }
    if (under) this.container.dataset.moon = "point";
    else if (this.container.dataset.moon === "point") delete this.container.dataset.moon;
  }

  /** A click on the map: on a Moon that can be clicked, the close-up opens, and nothing else hears of the click. */
  private onClick(event: MouseEvent): void {
    if (this.mode === "inspect") {
      // The close-up's own pointer (pointerup) decides; nothing under it hears of the click.
      if (event.target === this.gl.canvas) {
        event.stopPropagation();
        event.preventDefault();
      }
      return;
    }
    if (!(event.target instanceof Node) || !this.map.getCanvasContainer().contains(event.target)) return;
    const at = this.local(event);
    if (!this.covers(at.x, at.y)) return;
    if (this.press && !isClick(this.press, { x: event.clientX, y: event.clientY })) return;
    event.stopPropagation();
    event.preventDefault();
    this.enter();
  }

  private onDoubleClick(event: MouseEvent): void {
    const at = this.local(event);
    if ((this.mode === "inspect" && event.target === this.gl.canvas) || this.covers(at.x, at.y)) {
      event.stopPropagation();
      event.preventDefault();
    }
  }

  // ------------------------------------------------------------ the close-up

  /** Opens the close-up: the camera flies to beyond the Moon, the Moon half the window's height across. */
  private enter(): void {
    if (this.mode === "inspect" || !this.gl.ok || !this.view) return;
    const map = this.map;
    const middle = map.getCenter();
    const handlers = {} as Record<HandlerName, boolean>;
    for (const name of HANDLERS) handlers[name] = map[name].isEnabled();
    this.saved = {
      center: [middle.lng, middle.lat], zoom: map.getZoom(), bearing: map.getBearing(), handlers,
      followed: this.fleet.following ? this.fleet.selectedId : null,
    };
    this.setUnder(false);
    this.mode = "inspect";
    this.openedAt = performance.now();
    this.recentre = false;
    this.opacity = 1;
    bus.emit("moon:inspect", { on: true });
    map.stop();
    // The camera lets go of what it followed (or its next step would pull the map away), as after a drag.
    if (this.fleet.following) this.fleet.letGo(true);
    for (const name of HANDLERS) map[name].disable();
    this.gl.canvas.classList.add("is-inspecting");
    this.container.dataset.moon = "inspect";
    this.turn = IDENTITY;
    this.turning = null;
    this.gaps.length = 0;
    this.lastInspectPaint = 0;
    this.gap = clampGap(gapForMoonShare(OPEN_SHARE, this.container.clientHeight, map.getVerticalFieldOfView()));
    this.nearSideShown = null;
    if (this.note) this.note.hidden = false;
    this.gl.want("4k");
    const zoom = this.fitGap();
    this.ours = true;
    try {
      map.easeTo({ center: [this.under.lon, this.under.lat], zoom, bearing: 0, pitch: 0, duration: FLY_MS });
    } finally {
      this.ours = false;
    }
    this.ourCamera = this.cameraNow();
    this.sky.refreshHover();
    this.paint();
  }

  /** Puts the camera at the gap beyond the Moon, on the point under it (an instant move of the close-up's own). */
  private applyGap(): void {
    if (this.mode !== "inspect") return;
    const map = this.map;
    const zoom = this.fitGap();
    this.ours = true;
    try {
      map.jumpTo({ center: [this.under.lon, this.under.lat], zoom, bearing: 0 });
    } finally {
      this.ours = false;
    }
    this.ourCamera = this.cameraNow();
  }

  /**
   * The map's zoom for the gap; where the map's zoom limits do not allow it (a short window cannot zoom out far enough
   * for the largest gaps), the gap becomes the one they allow.
   */
  private fitGap(): number {
    const map = this.map, height = this.container.clientHeight, fov = map.getVerticalFieldOfView();
    const zoom = zoomForMoonGap(this.gap, this.under.lat, height, fov);
    const allowed = Math.min(map.getMaxZoom(), Math.max(map.getMinZoom(), zoom));
    if (allowed !== zoom) this.gap = gapForZoom(allowed, this.under.lat, height, fov);
    return allowed;
  }

  /** Any move of the map the close-up did not make closes it, where the map is (a resize is no move). */
  private onMoveStart(): void {
    if (this.mode !== "inspect" || this.ours) return;
    const camera = this.cameraNow(), ours = this.ourCamera;
    if (ours && !this.map.isMoving() && camera.lng === ours.lng && camera.lat === ours.lat && camera.zoom === ours.zoom
      && camera.bearing === ours.bearing) return;
    this.leave("quiet");
  }

  private turnTo(to: Mat3): void {
    if (this.mode !== "inspect") return;
    this.turning = { from: this.turn, to, at: performance.now() };
    this.schedule();
  }

  private onGrab(event: PointerEvent): void {
    // The main button only (a right or middle click neither turns the Moon nor closes the close-up).
    if (this.mode !== "inspect" || (event.pointerType === "mouse" && event.button !== 0)) return;
    this.gl.canvas.setPointerCapture(event.pointerId);
    this.pointers.set(event.pointerId, { fromX: event.clientX, fromY: event.clientY, x: event.clientX, y: event.clientY });
    this.turning = null;
    if (this.pointers.size === 1) {
      this.pinched = false;
      this.gl.canvas.classList.add("is-grabbing");
    } else if (this.pointers.size === 2) {
      this.pinched = true;
      this.pinch = { distance: this.pinchDistance(), gap: this.gap };
    }
  }

  private pinchDistance(): number {
    const [a, b] = [...this.pointers.values()];
    return a && b ? Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) : 1;
  }

  /** A drag turns the Moon (the surface under the pointer follows it); two fingers bring the camera nearer or farther. */
  private onDrag(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId);
    if (this.mode !== "inspect" || !pointer) return;
    const dx = event.clientX - pointer.x, dy = event.clientY - pointer.y;
    pointer.x = event.clientX;
    pointer.y = event.clientY;
    if (this.pointers.size >= 2) {
      if (this.pinch) {
        this.gap = clampGap(this.pinch.gap * this.pinch.distance / this.pinchDistance());
        this.applyGap();
      }
      return;
    }
    if (!this.view || !this.seen || this.seen.r <= 0 || (dx === 0 && dy === 0)) return;
    this.turn = dragTurn(this.turn, this.axes, this.view, dx, dy, this.seen.r);
    this.schedule();
  }

  /** Let go: a press that hardly moved is a click (on the earth it closes the close-up; on space or the Moon, nothing). */
  private onLetGo(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId);
    if (!pointer) return;
    this.pointers.delete(event.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (this.pointers.size > 0) return;
    this.gl.canvas.classList.remove("is-grabbing");
    // The keyboard stays with the map (a press put it on this canvas, which is hidden from screen readers).
    if (document.activeElement === this.gl.canvas) this.map.getCanvas().focus({ preventScroll: true });
    if (event.type !== "pointerup" || this.pinched || this.mode !== "inspect" || !this.view) return;
    // Not during the flight in, nor just after the close-up opened (the second click of a double-click on the Moon).
    if (this.map.isMoving() || performance.now() - this.openedAt < OPEN_CLICK_MS) return;
    if (!isClick({ x: pointer.fromX, y: pointer.fromY }, { x: event.clientX, y: event.clientY })) return;
    const at = this.local(event);
    if (pointedAt(this.view, this.centre, at.x, at.y) === "earth") this.leave("back");
  }

  private onWheel(event: WheelEvent): void {
    if (this.mode !== "inspect") return;
    event.preventDefault();
    const pixels = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 800 : 1;
    this.gap = clampGap(this.gap * Math.exp(event.deltaY * pixels * WHEEL_STEP));
    this.applyGap();
  }

  /** The close-up's keys, while the keyboard is not in a text box or a panel: arrows turn, Home undoes, + and - zoom. */
  private onKey(event: KeyboardEvent): void {
    if (this.mode !== "inspect" || event.ctrlKey || event.altKey || event.metaKey || !this.keysHere()) return;
    const view = this.view;
    let done = true;
    switch (event.key) {
      // An arrow shows what lies that way, as the map's own arrow keys do.
      case "ArrowLeft": if (view) this.turn = keyTurn(this.turn, this.axes, view, 1, 0); break;
      case "ArrowRight": if (view) this.turn = keyTurn(this.turn, this.axes, view, -1, 0); break;
      case "ArrowUp": if (view) this.turn = keyTurn(this.turn, this.axes, view, 0, 1); break;
      case "ArrowDown": if (view) this.turn = keyTurn(this.turn, this.axes, view, 0, -1); break;
      case "Home": this.turnTo(IDENTITY); break;
      case "+": case "=": this.gap = clampGap(this.gap / KEY_GAP); this.applyGap(); break;
      case "-": case "_": this.gap = clampGap(this.gap * KEY_GAP); this.applyGap(); break;
      default: done = false;
    }
    if (!done) return;
    this.turning = event.key === "Home" ? this.turning : null;
    event.preventDefault();
    event.stopPropagation();
    this.schedule();
  }

  /** The keyboard is on the page, the map, the close-up's note or a toolbar: not typing, not in a panel. */
  private keysHere(): boolean {
    const active = document.activeElement;
    if (!active || active === document.body || active === document.documentElement) return true;
    return Boolean(active.closest("#map, #moon-note, #toolbar-left, #toolbar-right"));
  }
}
