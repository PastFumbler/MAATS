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

import type { Layer, PickingInfo } from "@deck.gl/core";
import { ScatterplotLayer } from "@deck.gl/layers";
import type { Map as MapLibreMap } from "maplibre-gl";

import { bus } from "./bus";
import { inBox } from "./camlogic";
import type { Underlay } from "./fleet";
import { viewBox } from "./map";
import { cleanPins, pingAt, RINGS_AT_MOST, SPOT_RADIUS_PIXELS, spotsKey, spotsOfPins } from "./newslogic";
import type { NewsSpot } from "./newslogic";
import { NEWS_CHOSEN_RIM, NEWS_COLOURS, RIM_COLOUR } from "./palette";
import type { Ink } from "./palette";
import type { NewsPin } from "./protocol";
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
  private hovered: NewsSpot | null = null;
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");

  /** `following` says whether the map is keeping something in its middle right now. */
  constructor(private readonly map: MapLibreMap, private readonly following: () => boolean) {
    bus.on("state", (state) => {
      const on = state.layers.news === true;
      if (on === this.on) return;
      this.on = on;
      if (!on) this.switchOff();
      else this.setPins(bus.latest("news")?.pins ?? []);
    });
    bus.on("news", (brief) => { if (this.on) this.setPins(brief.pins); });
    bus.on("news:select", (selection) => {
      this.selected = selection?.id ?? null;
      if (selection?.from === "list") this.showOnMap(selection.id);
    });
    // The map moved under a resting pointer: the card must not stay behind.
    map.on("move", () => { if (this.hovered) this.hover(null, 0, 0); });
  }

  // What fleet.ts asks for (see Underlay).

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    if (!this.on || this.pinList.length === 0) return [];
    this.gather(zoom, scale);
    const still = this.calm.matches;
    const ping = still ? null : pingAt(performance.now());
    const dot = DOT_RADIUS * scale;
    // (The ink for a light map is the dark one.)
    const onLight = ink.label[0] < 128;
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
    const chosen = this.chosenSpot();
    if (this.hovered && this.hovered !== chosen) {
      layers.push(ringLayer("news-hover-ring", this.hovered.lon, this.hovered.lat, frame,
        HOVER_RING_PIXELS * scale, ink.ring));
    }
    return layers;
  }

  /** The circle whose item is open in the panel gets a white rim, drawn above the ships so that it can be found. */
  above(_zoom: number, scale: number): Layer[] {
    const chosen = this.on ? this.chosenSpot() : undefined;
    if (!chosen) return [];
    return [new ScatterplotLayer<NewsSpot>({
      id: "news-chosen",
      data: [chosen],
      getPosition: position,
      updateTriggers: { getPosition: `${chosen.lon},${chosen.lat}` },
      radiusUnits: "pixels",
      getRadius: CHOSEN_RADIUS * scale,
      filled: false,
      stroked: true,
      lineWidthUnits: "pixels",
      getLineWidth: 2,
      getLineColor: NEWS_CHOSEN_RIM,
    })];
  }

  owns(layerId: string): boolean {
    return layerId === "news-dots" || layerId === "news-halo";
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const spot = (info?.object as NewsSpot | undefined) ?? null;
    if (!spot) {
      if (!this.hovered) return;
      this.hovered = null;
      this.map.getCanvas().style.cursor = "";
      bus.emit("news:hover", null);
      return;
    }
    this.hovered = spot;
    this.map.getCanvas().style.cursor = "pointer";
    bus.emit("news:hover", {
      id: spot.id, x: pageX, y: pageY, title: spot.title, severity: spot.severity, kind: spot.kind,
      count: spot.ids.length,
    });
  }

  click(info: PickingInfo): void {
    const spot = info.object as NewsSpot | undefined;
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

  // Inside.

  private chosenSpot(): NewsSpot | undefined {
    const id = this.selected;
    return id === null ? undefined : this.spotList.find((spot) => spot.ids.includes(id));
  }

  private setPins(raw: unknown): void {
    this.pinList = cleanPins(raw);
    this.spotsZoom = NaN;
    if (this.pinList.length === 0) {
      this.spotList = this.drawn = this.ringed = [];
      this.key = "";
      this.hover(null, 0, 0);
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
    if (this.hovered) this.hover(null, 0, 0);
  }

  private switchOff(): void {
    this.setPins([]);
    this.selected = null;
  }

  /**
   * An item was chosen in the list: if its circle lies outside the view, the
   * map eases to it, at the zoom it has. Never while something is followed:
   * the map then belongs to the ship or plane.
   */
  private showOnMap(id: string): void {
    if (!this.on || this.following()) return;
    const pin = this.pinList.find((one) => one[0] === id);
    if (!pin || inBox(pin[1], pin[2], viewBox(this.map))) return;
    // (MapLibre jumps instead of gliding for those who asked for less motion.)
    this.map.easeTo({ center: [pin[2], pin[1]], duration: EASE_MS });
  }
}
