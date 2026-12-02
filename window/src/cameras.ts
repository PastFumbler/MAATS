// Cameras on the map: asks the engine for the cameras of the area in view
// once the view rests (from zoom 9, while the layer is on), and draws them as
// small glyphs under the ships and planes. A camera stands still: clicking
// one shows it in the details panel, and the map does not follow it.
//
// Cameras that stand on one spot (several views from one mast) share one
// marker, drawn as a small stack; the panel lists the views. Where markers
// lie close, the ones MAATS can show itself are drawn on top of link-only
// ones. The camera on show is drawn once more above the ships, so that it
// can be found in a busy port.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { api } from "./api";
import { bus } from "./bus";
import { boxInside, growBox, inBox, sourceOfCamera, spotsOf } from "./camlogic";
import type { Box, Spot } from "./camlogic";
import type { Underlay } from "./fleet";
import { viewBox } from "./map";
import { RIM_COLOUR } from "./palette";
import type { Ink } from "./palette";
import { CAMERAS_FROM_ZOOM } from "./protocol";
import type { CameraKind, CameraMarker, CameraMode } from "./protocol";
import { ringLayer } from "./selection";

/** The engine is asked for a box this much larger than the view, so that small moves need no new request. */
const MARGIN_SHARE = 0.25;
/** Requests are never closer together than this (the view never rests while something is followed). */
const ASK_GAP_MS = 1500;
/** An answer older than this is asked for again: lists change, and some sources are filled area by area. */
const ASK_AGAIN_MS = 5 * 60 * 1000;
/** After a failed request. */
const RETRY_MS = 10 * 1000;
/** The pointer must rest this long on a marker before its name is asked for. */
const NAME_AFTER_MS = 250;
/** Names remembered, so that one camera is asked about once. */
const NAMES_KEPT = 2000;

/** Glyph size in pixels where markers begin, and three zoom levels further in. */
const SIZE_FIRST = 13;
const SIZE_FULL = 19;
const RING_PIXELS = 14;
const HOVER_RING_PIXELS = 11;
/** A spot with several cameras shows a second glyph behind the first, this far up and to the right. */
const STACK_OFFSET: [number, number] = [4, -4];

// Cameras are a family of their own between the ships' blues and the planes'
// ambers: greens and pale tones. The kind picks the shade.
type Rgb = [number, number, number];
const KIND_COLOURS: Record<CameraKind, Rgb> = {
  road: [164, 226, 92],
  city: [238, 240, 220],
  port: [140, 240, 214],
  airport: [240, 226, 130],
  weather: [196, 206, 255],
  other: [176, 190, 182],
};

// ---------------------------------------------------------------- the glyphs

const CELL = 64;
const GAP = 16;
type Glyph = "picture" | "video" | "link";
const GLYPH_OF: Record<CameraMode, Glyph> = { image: "picture", hls: "video", youtube: "video", link: "link" };
const GLYPHS: readonly Glyph[] = ["picture", "video", "link"];

function cell(index: number) {
  return { x: index * (CELL + GAP), y: 0, width: CELL, height: CELL, mask: true };
}
/** Each glyph, and a fatter twin drawn dark underneath as a rim. */
const GLYPH_MAPPING: Record<string, ReturnType<typeof cell>> = {};
GLYPHS.forEach((glyph, index) => {
  GLYPH_MAPPING[glyph] = cell(2 * index);
  GLYPH_MAPPING[`${glyph}Rim`] = cell(2 * index + 1);
});

/** The camera's body: a rounded box with the viewfinder's bump on top. */
function body(context: CanvasRenderingContext2D, x: number): void {
  context.beginPath();
  context.roundRect(x + 9, 20, 46, 32, 7);
  context.roundRect(x + 22, 12, 20, 12, 3);
}

/**
 * The picture holding the camera glyphs, as a data URL (nothing is fetched).
 * A camera with a picture is a filled body with its lens cut out; one with
 * video has a play sign cut out instead; one that is only a link to a page
 * is an empty outline with an arrow leading out of it.
 */
function drawGlyphs(): string {
  const canvas = document.createElement("canvas");
  canvas.width = 2 * GLYPHS.length * (CELL + GAP);
  canvas.height = CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the camera glyphs on");
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineJoin = context.lineCap = "round";
  for (const glyph of GLYPHS) {
    const x = GLYPH_MAPPING[glyph]!.x;
    const rimX = GLYPH_MAPPING[`${glyph}Rim`]!.x;
    // The rim: the whole body, solid, and a little fatter.
    context.lineWidth = 9;
    body(context, rimX);
    context.fill();
    context.stroke();
    if (glyph === "link") {
      // Hollow, so that it looks emptier than a camera MAATS can show.
      context.lineWidth = 5;
      context.beginPath();
      context.roundRect(x + 11, 22, 42, 28, 6);
      context.stroke();
      context.beginPath();
      context.moveTo(x + 25, 43); context.lineTo(x + 39, 29);
      context.moveTo(x + 29, 29); context.lineTo(x + 39, 29); context.lineTo(x + 39, 39);
      context.stroke();
      continue;
    }
    body(context, x);
    context.fill();
    context.globalCompositeOperation = "destination-out";
    context.beginPath();
    if (glyph === "picture") context.arc(x + 32, 36, 9, 0, 2 * Math.PI);
    else { context.moveTo(x + 26, 27); context.lineTo(x + 42, 36); context.lineTo(x + 26, 45); context.closePath(); }
    context.fill();
    context.globalCompositeOperation = "source-over";
  }
  return canvas.toDataURL();
}

// ---------------------------------------------------------------- the layer

interface Asked { box: Box; view: Box; zoom: number; more: boolean; at: number; sources: string; }

export class Cameras implements Underlay {
  private readonly glyphs = drawGlyphs();
  private on = false;
  /** What says the engine's camera lists changed: every camera source's state and count. */
  private sourcesKey = "";
  /** Every camera the engine named for the area. */
  private markers: CameraMarker[] = [];
  /** The same cameras by spot, in drawing order; one marker is drawn per spot. */
  private spotList: Spot[] = [];
  private heads: CameraMarker[] = [];
  private stacked: CameraMarker[] = [];
  /** For each drawn marker's id, how many cameras its spot holds. */
  private readonly sizes = new Map<string, number>();
  private asked: Asked | null = null;
  private asking = false;
  private askedAt = -Infinity;
  private askTimer: number | undefined;
  private selected: string | null = null;
  private hovered: CameraMarker | null = null;
  private pointer = { x: 0, y: 0 };
  private nameTimer: number | undefined;
  private readonly names = new Map<string, string>();

  constructor(private readonly map: MapLibreMap) {
    bus.on("state", (state) => {
      const on = state.layers.cameras === true;
      const key = state.sources.filter((source) => source.kind === "cameras")
        .map((source) => `${source.id} ${source.state} ${source.count}`).join("|");
      const changed = on !== this.on || key !== this.sourcesKey;
      this.on = on;
      this.sourcesKey = key;
      if (!on) this.switchOff();
      else if (changed) this.consider();
    });
    bus.on("view", () => this.consider());
    bus.on("camera:select", (selection) => { this.selected = selection?.id ?? null; });
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || zoom < CAMERAS_FROM_ZOOM || this.markers.length === 0) return [];
    const grown = Math.min(1, (zoom - CAMERAS_FROM_ZOOM) / 3);
    const size = (SIZE_FIRST + (SIZE_FULL - SIZE_FIRST) * grown) * scale;
    const shared = {
      data: this.heads,
      iconAtlas: this.glyphs,
      iconMapping: GLYPH_MAPPING,
      sizeUnits: "pixels",
      getSize: size,
      getPosition: (marker: CameraMarker) => [marker[2], marker[1]] as [number, number],
    } as const;
    const layers: Layer[] = [
      // Behind a spot with several cameras, a second glyph: a small stack.
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras-stack-rim", data: this.stacked, getPixelOffset: STACK_OFFSET,
        getIcon: (marker) => `${GLYPH_OF[marker[3]] ?? "link"}Rim`,
        getColor: RIM_COLOUR,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras-stack", data: this.stacked, getPixelOffset: STACK_OFFSET,
        getIcon: (marker) => GLYPH_OF[marker[3]] ?? "link",
        getColor: (marker) => KIND_COLOURS[marker[4]] ?? KIND_COLOURS.other,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras-rim",
        getIcon: (marker) => `${GLYPH_OF[marker[3]] ?? "link"}Rim`,
        getColor: RIM_COLOUR,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "cameras",
        getIcon: (marker) => GLYPH_OF[marker[3]] ?? "link",
        getColor: (marker) => KIND_COLOURS[marker[4]] ?? KIND_COLOURS.other,
        pickable: true,
      }),
    ];
    if (this.hovered && !this.sameSpot(this.hovered, this.selectedMarker())) {
      layers.push(ringLayer("camera-hover-ring", this.hovered[2], this.hovered[1], frame,
        HOVER_RING_PIXELS * scale, ink.ring));
    }
    return layers;
  }

  /** The camera on show, once more, drawn above the ships and planes with its ring (it cannot be pointed at there). */
  above(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    const marker = this.on && zoom >= CAMERAS_FROM_ZOOM ? this.selectedMarker() : undefined;
    if (!marker) return [];
    const grown = Math.min(1, (zoom - CAMERAS_FROM_ZOOM) / 3);
    const shared = {
      data: [marker],
      iconAtlas: this.glyphs,
      iconMapping: GLYPH_MAPPING,
      sizeUnits: "pixels",
      getSize: (SIZE_FIRST + (SIZE_FULL - SIZE_FIRST) * grown) * scale,
      getPosition: (one: CameraMarker) => [one[2], one[1]] as [number, number],
    } as const;
    return [
      new IconLayer<CameraMarker>({
        ...shared, id: "camera-chosen-rim",
        getIcon: (one) => `${GLYPH_OF[one[3]] ?? "link"}Rim`,
        getColor: RIM_COLOUR,
      }),
      new IconLayer<CameraMarker>({
        ...shared, id: "camera-chosen",
        getIcon: (one) => GLYPH_OF[one[3]] ?? "link",
        getColor: (one) => KIND_COLOURS[one[4]] ?? KIND_COLOURS.other,
      }),
      ringLayer("camera-ring", marker[2], marker[1], frame, RING_PIXELS * scale, ink.ring),
    ];
  }

  owns(layerId: string): boolean {
    return layerId === "cameras";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const marker = (info?.object as CameraMarker | undefined) ?? null;
    clearTimeout(this.nameTimer);
    if (!marker) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("camera:hover", null);
      return;
    }
    this.hovered = marker;
    this.pointer = { x: pageX, y: pageY };
    this.map.getCanvas().style.cursor = "pointer";
    this.announceHover();
    const id = marker[0];
    if (this.nameOf(marker) !== null) return;
    // Markers carry no name: it is asked for once the pointer rests on one.
    this.nameTimer = window.setTimeout(() => {
      api.getCamera(id).then((detail) => {
        if (this.names.size >= NAMES_KEPT) this.names.clear();
        this.names.set(id, detail.name ?? "");
        if (this.hovered?.[0] === id) this.announceHover();
      }, () => { /* the card simply stays without a name */ });
    }, NAME_AFTER_MS);
  }

  click(info: PickingInfo): void {
    const marker = info.object as CameraMarker | undefined;
    if (marker) bus.emit("camera:select", { id: marker[0] });
  }

  // For tests and the console (window.__maats.cameras).

  /** Every camera of the area right now (those that share a spot share one drawn marker). */
  list(): CameraMarker[] {
    return this.markers;
  }

  /** The spots drawn right now: the camera whose marker is drawn, and every camera of the spot. */
  spots(): Spot[] {
    return this.spotList;
  }

  // Inside.

  private nameOf(marker: CameraMarker): string | null {
    return this.names.get(marker[0]) ?? marker[5] ?? null;
  }

  private selectedMarker(): CameraMarker | undefined {
    return this.selected === null ? undefined : this.markers.find((marker) => marker[0] === this.selected);
  }

  private sameSpot(a: CameraMarker, b: CameraMarker | undefined): boolean {
    return b !== undefined && a[1].toFixed(4) === b[1].toFixed(4) && a[2].toFixed(4) === b[2].toFixed(4);
  }

  private announceHover(): void {
    const marker = this.hovered;
    if (!marker) return;
    bus.emit("camera:hover", {
      id: marker[0], x: this.pointer.x, y: this.pointer.y, kind: marker[4], mode: marker[3],
      name: this.nameOf(marker), count: this.sizes.get(marker[0]) ?? 1,
    });
  }

  private switchOff(): void {
    clearTimeout(this.askTimer);
    this.askTimer = undefined;
    this.asked = null;
    this.hover(null, 0, 0);
    this.setMarkers([], false);
    // A camera on show belongs to the layer: it closes with it.
    if (bus.latest("camera:select")) bus.emit("camera:select", null);
  }

  private setMarkers(markers: CameraMarker[], more: boolean): void {
    if (markers.length === 0 && this.markers.length === 0) {
      this.announce(more);
      return;
    }
    this.markers = markers;
    this.spotList = spotsOf(markers);
    this.heads = this.spotList.map((spot) => spot.head);
    this.stacked = this.spotList.filter((spot) => spot.ids.length > 1).map((spot) => spot.head);
    this.sizes.clear();
    for (const spot of this.spotList) this.sizes.set(spot.head[0], spot.ids.length);
    // The marker under the pointer may be gone, or no longer the one drawn for its spot.
    if (this.hovered && !this.heads.some((marker) => marker[0] === this.hovered![0])) this.hover(null, 0, 0);
    this.announce(more);
  }

  /** Tells the interface how many cameras are in view and whose they are. */
  private announce(more: boolean): void {
    const box = viewBox(this.map);
    const inView = this.map.getZoom() < CAMERAS_FROM_ZOOM ? []
      : this.markers.filter((marker) => inBox(marker[1], marker[2], box));
    const sources = [...new Set(inView.map((marker) => sourceOfCamera(marker[0])))].sort();
    const told = { count: inView.length, more, sources };
    if (JSON.stringify(bus.latest("cameras:shown")) !== JSON.stringify(told)) bus.emit("cameras:shown", told);
  }

  /** The view or the lists changed: decides whether the engine must be asked again. */
  private consider(): void {
    if (!this.on) return;
    if (this.map.getZoom() < CAMERAS_FROM_ZOOM) {
      // Nothing is drawn or asked for out here; what was fetched is dropped.
      this.asked = null;
      this.setMarkers([], false);
      return;
    }
    this.announce(this.asked?.more ?? false);
    const box = viewBox(this.map);
    const asked = this.asked;
    const needed = asked === null
      || asked.sources !== this.sourcesKey
      || !boxInside(box, asked.box)
      // The engine held cameras back: a closer or a moved view may be given the others.
      || (asked.more && (this.map.getZoom() > asked.zoom + 0.25 || !boxInside(box, asked.view)))
      || performance.now() - asked.at > ASK_AGAIN_MS;
    if (needed) this.askSoon(Math.max(0, this.askedAt + ASK_GAP_MS - performance.now()));
  }

  private askSoon(wait: number): void {
    if (this.asking || this.askTimer !== undefined) return;
    this.askTimer = window.setTimeout(() => {
      this.askTimer = undefined;
      void this.ask();
    }, wait);
  }

  private async ask(): Promise<void> {
    if (!this.on || this.map.getZoom() < CAMERAS_FROM_ZOOM) return;
    const view = viewBox(this.map);
    const box = growBox(view, MARGIN_SHARE);
    const sources = this.sourcesKey;
    this.asking = true;
    this.askedAt = performance.now();
    let failed = false;
    try {
      const answer = await api.getCameras(box, this.map.getZoom());
      // Switched off, or zoomed out, while the engine was thinking.
      if (!this.on || this.map.getZoom() < CAMERAS_FROM_ZOOM) return;
      const cameras = Array.isArray(answer?.cameras) ? answer.cameras : [];
      this.asked = { box, view, zoom: this.map.getZoom(), more: answer?.more === true, at: performance.now(), sources };
      this.setMarkers(cameras, this.asked.more);
    } catch (error) {
      console.warn("could not read the cameras of this area", error);
      failed = true;
    } finally {
      this.asking = false;
    }
    if (failed) this.askSoon(RETRY_MS);
    // The view may have moved on, or the lists changed, while this was under way.
    else if (!boxInside(viewBox(this.map), box) || sources !== this.sourcesKey) this.consider();
  }
}
