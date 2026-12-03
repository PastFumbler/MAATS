// News on the map: one circle for every news item that has a position and is
// a disruption (the engine decides which: its "pins"). A steady dot in the
// colour of its severity with a dark middle (so that it is never taken for a
// plane's dot), and a ring that grows out of it and fades, calmly, once every
// 2.4 seconds. Drawn in the fleet's overlay underneath the cameras, ships and
// planes, at every zoom while the News layer is on.
//
// The pointer finds a circle anywhere within the ring's resting width (an
// unseen disc of twelve pixels), not only on the dot: among ships and planes
// the dot itself is often covered. A ship or plane directly under the
// pointer still wins; under a parked plane a circle can only be opened from
// the list.
//
// What it costs: the dots are drawn once and left alone; the rings are one
// small layer of at most twenty circles whose size and fade are two numbers
// handed to the graphics card each frame. Nothing is rebuilt per frame.
//
// A news item about a SHIP SINKING is no circle: it has a marker of its own
// ("Sinking ships" in docs/ARCHITECTURE.md), drawn above the circles and
// under the ships, planes and cameras: the glyph of a ship heeled over on a
// wave line, white on a disc of deep magenta (a colour used for nothing
// else), with a ring of the same colour that grows and fades once every four
// seconds, slower than the circles' ring, so that it reads as another thing.
// The same costs: the markers are drawn once; the ring is two numbers a frame.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { IconLayer, ScatterplotLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { inBox } from "./camlogic";
import type { Underlay } from "./fleet";
import { viewBox } from "./map";
import {
  cleanPins, cleanSinkings, pingAt, RINGS_AT_MOST, SINK_PLACE_WORDS, SINK_RINGS_AT_MOST, sinkKey, sinkPingAt,
  sinkSpotsOf, SPOT_RADIUS_PIXELS, spotsKey, spotsOfPins,
} from "./newslogic";
import type { NewsSpot, SinkSpot } from "./newslogic";
import { INK_ON_NEON, NEWS_CHOSEN_RIM, NEWS_COLOURS, RIM_COLOUR, SINKING } from "./palette";
import type { Ink } from "./palette";
import type { NewsPin, NewsSink } from "./protocol";
import { mapScale } from "./scale";
import { ringLayer } from "./selection";

/** The dot is about 12 pixels across: a little larger than a plane's. */
const DOT_RADIUS = 6;
/** Its dark middle. */
const CENTRE_RADIUS = 2.2;
const CENTRE_COLOUR: [number, number, number, number] = [16, 20, 28, 255];
/** The unseen disc round a dot that the pointer finds. */
const HALO_RADIUS = 12;
/** The ring starts at the dot's edge and ends this far out. */
const RING_RADIUS_FULL = 21;
/** With reduced motion: one ring, standing still, this far out. */
const RING_RADIUS_STILL = 10;
const RING_OPACITY_AT_MOST = 0.85;
const RING_OPACITY_STILL = 0.55;
const CHOSEN_RADIUS = 8.5;
const HOVER_RING_PIXELS = 12;
/** The circles are gathered into spots again when the zoom has changed by this much. */
const ZOOM_STEP = 0.05;
/** How long the map takes to ease to an item chosen in the list. */
const EASE_MS = 900;
/** An item chosen on the alert banner is shown at least this close in. */
const ALERT_ZOOM_AT_LEAST = 5;

/** The sinking marker: its disc, the glyph on it, the ring, and the unseen disc the pointer finds. */
const SINK_DISC_RADIUS = 10;
const SINK_GLYPH_SIZE = 17;
const SINK_HALO_RADIUS = 14;
const SINK_RING_FULL = 30;
const SINK_RING_STILL = 15;
const SINK_RING_OPACITY_AT_MOST = 0.9;
const SINK_RING_OPACITY_STILL = 0.6;
const SINK_CHOSEN_RADIUS = 13;
const SINK_FILL: [number, number, number, number] = [...SINKING, 255];
const SINK_RING_ON_LIGHT: [number, number, number, number] = [SINKING[0] * 0.75, SINKING[1] * 0.75, SINKING[2] * 0.75, 255];
const WHITE: [number, number, number, number] = [255, 255, 255, 255];

/**
 * The sign of a ship in distress, the same shape as #i-sinking in index.html
 * (a 24-unit box): a hull heeled over, its mast, and the wave line it sinks
 * into. Painted white into a small picture that deck.gl draws on the disc.
 */
const SINKING_HULL = "M6.1 8.7L19.3 13.5L16 16.6L6.6 13.2z";
const SINKING_MAST = "M12.7 11.1L14.7 5.5";
const SINKING_WAVE = "M2.5 18.6q2.4-1.7 4.8 0t4.8 0t4.8 0t4.8 0";
const GLYPH_CELL = 64;
const GLYPH_MAPPING = { sinking: { x: 0, y: 0, width: GLYPH_CELL, height: GLYPH_CELL, mask: true } };

function drawSinkingGlyph(): string {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = GLYPH_CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the sinking glyph on");
  context.scale(GLYPH_CELL / 24, GLYPH_CELL / 24);
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineJoin = context.lineCap = "round";
  context.fill(new Path2D(SINKING_HULL));
  context.lineWidth = 1.9;
  context.stroke(new Path2D(SINKING_MAST));
  context.lineWidth = 2;
  context.stroke(new Path2D(SINKING_WAVE));
  return canvas.toDataURL();
}

const sinkPosition = (spot: SinkSpot): [number, number] => [spot.lon, spot.lat];

type Rgba = [number, number, number, number];
const fill = (spot: NewsSpot): Rgba => [...(NEWS_COLOURS[spot.severity] ?? NEWS_COLOURS[1]!), 255] as Rgba;
/** The ring on a light map: the same colour deepened, or the pale yellow would not show. */
const RING_SHARE_ON_LIGHT = 0.62;
const deep = (spot: NewsSpot): Rgba => {
  const [r, g, b] = fill(spot);
  return [r * RING_SHARE_ON_LIGHT, g * RING_SHARE_ON_LIGHT, b * RING_SHARE_ON_LIGHT, 255];
};
const position = (spot: NewsSpot): [number, number] => [spot.lon, spot.lat];

export class News implements Underlay {
  private on = false;
  private pinList: NewsPin[] = [];
  /** The circles really drawn: most severe first, then newest. */
  private spotList: NewsSpot[] = [];
  /** The same, least severe first: the order they are drawn in, so that the worst lies on top. */
  private drawn: NewsSpot[] = [];
  /** The spots that carry a ring. */
  private ringed: NewsSpot[] = [];
  private spotsZoom = NaN;
  private spotsScale = NaN;
  private key = "";
  private selected: string | null = null;
  private hovered: NewsSpot | SinkSpot | null = null;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  /** The sinking markers: as the engine sent them, gathered into spots, and the order they are drawn in. */
  private sinkList: NewsSink[] = [];
  private sinkSpotList: SinkSpot[] = [];
  private sinkDrawn: SinkSpot[] = [];
  private sinkRinged: SinkSpot[] = [];
  private sinkZoom = NaN;
  private sinkScale = NaN;
  private sinkKeyNow = "";
  private glyph: string | null = null;

  /** `following` says whether the map is keeping something in its middle right now. */
  constructor(private readonly map: MapLibreMap, private readonly following: () => boolean) {
    bus.on("state", (state) => {
      const on = state.layers.news === true;
      if (on === this.on) return;
      this.on = on;
      if (!on) this.switchOff();
      else {
        this.setPins(bus.latest("news")?.pins ?? []);
        this.setSinkings(bus.latest("news")?.sinkings ?? []);
      }
    });
    bus.on("news", (brief) => {
      if (!this.on) return;
      this.setPins(brief.pins);
      this.setSinkings(brief.sinkings);
    });
    bus.on("news:select", (selection) => {
      this.selected = selection?.id ?? null;
      if (selection?.from === "list" || selection?.from === "alert") this.showOnMap(selection.id, selection.from);
    });
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || (this.pinList.length === 0 && this.sinkList.length === 0)) return [];
    const layers = this.pinList.length ? this.circleLayers(zoom, scale, ink) : [];
    if (this.sinkList.length) layers.push(...this.sinkLayers(zoom, scale, ink));
    const chosen = this.chosenSpot();
    if (this.hovered && this.hovered !== chosen) {
      layers.push(ringLayer("news-hover-ring", this.hovered.lon, this.hovered.lat, frame,
        ("placement" in this.hovered ? SINK_HALO_RADIUS : HOVER_RING_PIXELS) * scale, ink.ring));
    }
    return layers;
  }

  private circleLayers(zoom: number, scale: number, ink: Ink): Layer[] {
    this.gather(zoom, scale);
    const still = this.calm.matches;
    const ping = still ? null : pingAt(performance.now());
    const dot = DOT_RADIUS * scale;
    // (The ink for a light map is the dark one.)
    // The neon map has white words but pale sand land: draw as on a light map.
    const onLight = ink.label[0] < 128 || ink === INK_ON_NEON;
    const layers: Layer[] = [
      // What the pointer finds: drawn with no colour at all, underneath everything.
      new ScatterplotLayer<NewsSpot>({
        id: "news-halo",
        data: this.drawn,
        getPosition: position,
        radiusUnits: "pixels",
        getRadius: HALO_RADIUS * scale,
        getFillColor: [0, 0, 0, 0],
        stroked: false,
        pickable: true,
      }),
      // The ring. Its size and its fade are the same for every circle, so they
      // are plain numbers: nothing is worked out per circle, frame after frame.
      new ScatterplotLayer<NewsSpot>({
        id: "news-rings",
        data: still ? this.drawn : this.ringed,
        getPosition: position,
        radiusUnits: "pixels",
        getRadius: ping ? dot + (RING_RADIUS_FULL * scale - dot) * ping.grow : RING_RADIUS_STILL * scale,
        opacity: ping ? RING_OPACITY_AT_MOST * ping.alpha : RING_OPACITY_STILL,
        filled: false,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: (onLight ? 2 : 1.6) * scale,
        getLineColor: onLight ? deep : fill,
        updateTriggers: { getLineColor: onLight },
      }),
      new ScatterplotLayer<NewsSpot>({
        id: "news-dots",
        data: this.drawn,
        getPosition: position,
        radiusUnits: "pixels",
        getRadius: dot,
        getFillColor: fill,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 1.5,
        getLineColor: RIM_COLOUR,
        pickable: true,
      }),
      new ScatterplotLayer<NewsSpot>({
        id: "news-centres",
        data: this.drawn,
        getPosition: position,
        radiusUnits: "pixels",
        getRadius: CENTRE_RADIUS * scale,
        getFillColor: CENTRE_COLOUR,
        stroked: false,
      }),
    ];
    return layers;
  }

  /** The sinking markers: above the circles, under the ships, planes and cameras. */
  private sinkLayers(zoom: number, scale: number, ink: Ink): Layer[] {
    this.gatherSinkings(zoom, scale);
    this.glyph ??= drawSinkingGlyph();
    const still = this.calm.matches;
    const ping = still ? null : sinkPingAt(performance.now());
    const disc = SINK_DISC_RADIUS * scale;
    // The neon map has white words but pale sand land: draw as on a light map.
    const onLight = ink.label[0] < 128 || ink === INK_ON_NEON;
    return [
      new ScatterplotLayer<SinkSpot>({
        id: "news-sink-halo",
        data: this.sinkDrawn,
        getPosition: sinkPosition,
        radiusUnits: "pixels",
        getRadius: SINK_HALO_RADIUS * scale,
        getFillColor: [0, 0, 0, 0],
        stroked: false,
        pickable: true,
      }),
      new ScatterplotLayer<SinkSpot>({
        id: "news-sink-rings",
        data: still ? this.sinkDrawn : this.sinkRinged,
        getPosition: sinkPosition,
        radiusUnits: "pixels",
        getRadius: ping ? disc + (SINK_RING_FULL * scale - disc) * ping.grow : SINK_RING_STILL * scale,
        opacity: ping ? SINK_RING_OPACITY_AT_MOST * ping.alpha : SINK_RING_OPACITY_STILL,
        filled: false,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 2 * scale,
        getLineColor: onLight ? SINK_RING_ON_LIGHT : SINK_FILL,
        updateTriggers: { getLineColor: onLight },
      }),
      new ScatterplotLayer<SinkSpot>({
        id: "news-sink-discs",
        data: this.sinkDrawn,
        getPosition: sinkPosition,
        radiusUnits: "pixels",
        getRadius: disc,
        getFillColor: SINK_FILL,
        stroked: true,
        lineWidthUnits: "pixels",
        getLineWidth: 1.5,
        getLineColor: RIM_COLOUR,
        pickable: true,
      }),
      new IconLayer<SinkSpot>({
        id: "news-sink-glyphs",
        data: this.sinkDrawn,
        iconAtlas: this.glyph,
        iconMapping: GLYPH_MAPPING,
        getIcon: () => "sinking",
        sizeUnits: "pixels",
        getSize: SINK_GLYPH_SIZE * scale,
        getPosition: sinkPosition,
        getColor: WHITE,
      }),
    ];
  }

  /** The circle whose item is open in the panel gets a white rim, drawn above the ships so that it can be found. */
  above(_zoom: number, scale: number): Layer[] {
    const chosen = this.on ? this.chosenSpot() : undefined;
    if (!chosen) return [];
    return [new ScatterplotLayer<NewsSpot | SinkSpot>({
      id: "news-chosen",
      data: [chosen],
      getPosition: (spot) => [spot.lon, spot.lat],
      updateTriggers: { getPosition: `${chosen.lon},${chosen.lat}` },
      radiusUnits: "pixels",
      getRadius: ("placement" in chosen ? SINK_CHOSEN_RADIUS : CHOSEN_RADIUS) * scale,
      filled: false,
      stroked: true,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      getLineColor: NEWS_CHOSEN_RIM,
    })];
  }

  owns(layerId: string): boolean {
    return layerId === "news-dots" || layerId === "news-halo" || layerId === "news-sink-discs"
      || layerId === "news-sink-halo";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const spot = (info?.object as NewsSpot | SinkSpot | undefined) ?? null;
    if (!spot) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("news:hover", null);
      return;
    }
    this.hovered = spot;
    this.map.getCanvas().style.cursor = "pointer";
    const placement = "placement" in spot ? (spot as SinkSpot).placement : null;
    bus.emit("news:hover", {
      id: spot.id, x: pageX, y: pageY, title: spot.title, severity: spot.severity, kind: spot.kind,
      count: spot.ids.length, sinking: placement !== null,
      ...(placement !== null ? { place: SINK_PLACE_WORDS[placement] } : {}),
    });
  }

  click(info: PickingInfo): void {
    const spot = info.object as NewsSpot | SinkSpot | undefined;
    // The others of the circle go along: the panel lists them under "Also at this spot".
    if (spot) bus.emit("news:select", { id: spot.id, from: "map", mates: spot.ids.slice(1) });
  }

  // For tests and the console (window.__maats.news).

  /** The pins held, as the engine sent them. */
  pins(): NewsPin[] {
    return this.pinList;
  }

  /** The circles really drawn right now, with where each is on the page. */
  spots(): { id: string; ids: string[]; lat: number; lon: number; severity: number; x: number; y: number }[] {
    if (!this.on) return [];
    this.gather(this.map.getZoom(), mapScale());
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.spotList.map((spot) => {
      const at = this.map.project([spot.lon, spot.lat]);
      return {
        id: spot.id, ids: spot.ids, lat: spot.lat, lon: spot.lon, severity: spot.severity,
        x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      };
    });
  }

  /** How many rings are being animated: none with reduced motion. */
  moving(): number {
    if (!this.on || this.calm.matches) return 0;
    this.gather(this.map.getZoom(), mapScale());
    return this.ringed.length;
  }

  /** The sinking markers really drawn right now, with where each is on the page. */
  sinkings(): { id: string; ids: string[]; lat: number; lon: number; placement: string; x: number; y: number }[] {
    if (!this.on) return [];
    this.gatherSinkings(this.map.getZoom(), mapScale());
    const corner = this.map.getContainer().getBoundingClientRect();
    return this.sinkSpotList.map((spot) => {
      const at = this.map.project([spot.lon, spot.lat]);
      return {
        id: spot.id, ids: spot.ids, lat: spot.lat, lon: spot.lon, placement: spot.placement,
        x: corner.left + window.scrollX + at.x, y: corner.top + window.scrollY + at.y,
      };
    });
  }

  /** How many sinking rings move: none with reduced motion. */
  sinkingMoving(): number {
    if (!this.on || this.calm.matches) return 0;
    this.gatherSinkings(this.map.getZoom(), mapScale());
    return this.sinkRinged.length;
  }

  // Inside.

  private chosenSpot(): NewsSpot | SinkSpot | undefined {
    const id = this.selected;
    if (id === null) return undefined;
    return this.sinkSpotList.find((spot) => spot.ids.includes(id)) ?? this.spotList.find((spot) => spot.ids.includes(id));
  }

  private setSinkings(raw: unknown): void {
    // (net.ts has checked them already; checked again, it costs nothing and the layer relies on it.)
    this.sinkList = cleanSinkings(raw);
    this.sinkZoom = NaN;
    if (this.sinkList.length === 0) {
      this.sinkSpotList = this.sinkDrawn = this.sinkRinged = [];
      this.sinkKeyNow = "";
      if (this.hovered && "placement" in this.hovered) this.hover(null, 0, 0);
    }
  }

  /** As gather(), for the sinking markers: they gather among themselves only, never with circles. */
  private gatherSinkings(zoom: number, scale: number): void {
    if (Math.abs(zoom - this.sinkZoom) < ZOOM_STEP && scale === this.sinkScale) return;
    this.sinkZoom = zoom;
    this.sinkScale = scale;
    const spots = sinkSpotsOf(this.sinkList, zoom, SPOT_RADIUS_PIXELS * scale);
    const key = sinkKey(spots);
    if (key === this.sinkKeyNow) return;
    this.sinkKeyNow = key;
    this.sinkSpotList = spots;
    // The newest on top: drawn last.
    this.sinkDrawn = [...spots].reverse();
    this.sinkRinged = spots.slice(0, SINK_RINGS_AT_MOST).reverse();
    if (this.hovered && "placement" in this.hovered) this.hover(null, 0, 0);
  }

  private setPins(raw: unknown): void {
    this.pinList = cleanPins(raw);
    this.spotsZoom = NaN;
    if (this.pinList.length === 0) {
      this.spotList = this.drawn = this.ringed = [];
      this.key = "";
      if (this.hovered && !("placement" in this.hovered)) this.hover(null, 0, 0);
    }
  }

  /**
   * Gathers the pins into the circles drawn at this zoom. Which pins lie
   * within twelve pixels of each other depends on the zoom alone, so this
   * runs when the zoom or the pins change and not while the map is only moved.
   * The lists handed to deck.gl stay the same objects until the circles
   * really change: only then is anything sent to the graphics card anew.
   */
  private gather(zoom: number, scale: number): void {
    if (Math.abs(zoom - this.spotsZoom) < ZOOM_STEP && scale === this.spotsScale) return;
    this.spotsZoom = zoom;
    this.spotsScale = scale;
    const spots = spotsOfPins(this.pinList, zoom, SPOT_RADIUS_PIXELS * scale);
    const key = spotsKey(spots);
    if (key === this.key) return;
    this.key = key;
    this.spotList = spots;
    this.drawn = [...spots].reverse();
    this.ringed = spots.slice(0, RINGS_AT_MOST).reverse();
    // The circle under the pointer may have merged into another one.
    if (this.hovered && !("placement" in this.hovered)) this.hover(null, 0, 0);
  }

  private switchOff(): void {
    this.setPins([]);
    this.setSinkings([]);
    this.selected = null;
  }

  /**
   * An item was chosen in the list: if its circle (or sinking marker) lies
   * outside the view, the map eases to it, at the zoom it has. Chosen on the
   * alert banner, it also comes in to at least zoom 5. Never while something
   * is followed: the map then belongs to the ship or plane.
   */
  private showOnMap(id: string, from: "list" | "alert"): void {
    if (!this.on || this.following()) return;
    const at = this.whereIs(id);
    if (!at) return;
    const closer = from === "alert" && this.map.getZoom() < ALERT_ZOOM_AT_LEAST;
    if (!closer && inBox(at[0], at[1], viewBox(this.map))) return;
    // (MapLibre jumps instead of gliding for those who asked for less motion.)
    this.map.easeTo({ center: [at[1], at[0]], duration: EASE_MS, ...(closer ? { zoom: ALERT_ZOOM_AT_LEAST } : {}) });
  }

  /** [lat, lon] of an item on the map: a circle, a sinking marker, or an alert that carries a position. */
  private whereIs(id: string): [number, number] | null {
    const pin = this.pinList.find((one) => one[0] === id);
    if (pin) return [pin[1], pin[2]];
    const sink = this.sinkList.find((one) => one[0] === id);
    if (sink) return [sink[1], sink[2]];
    const alert = bus.latest("news")?.alerts.find((one) => one[0] === id);
    return alert && alert[8] !== null && alert[9] !== null ? [alert[8], alert[9]] : null;
  }
}
