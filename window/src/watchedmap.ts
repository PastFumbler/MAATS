// Watched areas on the map (docs/ARCHITECTURE.md, "Watched areas (part 1)"): ONE map module. It draws the areas the
// News tab's block (ui/watchedareas.ts) sends ("areas:map"): each outline with a faint fill, in the map's own style
// (so it survives a change of look and is drawn on the globe as on the flat map), and each name as a label in the
// fleet's overlay. "Show on map" ("areas:fit") fits the map to an area, across the 180 degree line too.
//
// It is also the drawing tool ("areas:draw"): a box dragged from corner to corner, or a freehand loop drawn with the
// pointer, on the flat map or on the globe. While drawing, the map's own drag, zoom and keys are switched off (as the
// Moon's close-up does, moon.ts), the pointer is caught on the map before MapLibre and deck.gl see it (so nothing is
// selected), and the line drawn so far is shown. Escape, the block's Cancel, the layer switched off, the globe
// switched or the Moon opened end it. One stroke per drawing: the result goes back as "areas:drawn".
//
// Nothing in it can be pointed at; it asks nothing of the engine.

import type { Layer } from "@deck.gl/core";
import { PathLayer, TextLayer } from "@deck.gl/layers";
import type { GeoJSONSource, LayerSpecification, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";

import { bus } from "./bus";
import type { Underlay } from "./fleet";
import { SDF_TEXT } from "./glyphs";
import { FAR_SIDE } from "./globe";
import { addToEveryStyle, pointOnMap } from "./map";
import type { Ink } from "./palette";
import {
  BOX_PX_LEAST, boxFromCorners, checkShape, closeLoop, densify, FIT_ZOOM_MOST, fitBoundsOf, FREE_POINTS_LEAST,
  FREE_PX_LEAST, POLE_JUMP, RAW_MOST, simplifyLoop, STEP_PX, wireRing, wrapLon,
} from "./watchedareaslogic";
import type { Box, DrawKind, DrawResult, LonLat, MapArea, StrokePoint } from "./watchedareaslogic";
import { hazardAreasBefore } from "./wxlogic";

export const AREAS_SOURCE = "watched-areas";
export const AREAS_FILL = "watched-areas-fill";
export const AREAS_LINE = "watched-areas-line";
const COLOUR = "#38bdf8";
const FILL_OPACITY = 0.08;
type Rgba = [number, number, number, number];
const SKETCH: Rgba = [56, 189, 248, 255];
const EDGE: Rgba = [6, 10, 16, 200];
const WHITE: Rgba = [255, 255, 255, 255];
const HALO: Rgba = [6, 10, 16, 235];
const LABEL_SIZE = 12;
const FIT_PADDING = 60;
const FLY_MS = 1500;
/** A click that ends a stroke is swallowed this long after it (it would select what lies under it). */
const CLICK_AFTER_MS = 600;

const HANDLERS = ["dragPan", "scrollZoom", "boxZoom", "dragRotate", "keyboard", "doubleClickZoom", "touchZoomRotate"] as const;
type HandlerName = typeof HANDLERS[number];

/** What the drawing tool needs of the fleet: to let go of what the camera follows, and to put the wheel right. */
export interface DrawFleet {
  readonly following: boolean;
  letGo(keepZoom?: boolean): void;
  zoomHandlersReset(roundMiddle: boolean): void;
}

/** What the layer offers tests and the console (window.__maats.watchedAreas). */
export interface WatchedMapProbe {
  on: boolean;
  areas: { id: string; name: string; points: number; label: LonLat; span: number }[];
  sketch: number | null;
  style: { source: boolean; fill: boolean; line: boolean };
  draw: { drawing: DrawKind | null; stroke: boolean; points: number; handlersOff: boolean };
}

const EMPTY: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };

export class WatchedMap implements Underlay {
  private areas: MapArea[] = [];
  private sketch: LonLat[] | null = null;
  private data: GeoJSON.FeatureCollection = EMPTY;
  private sourceData: GeoJSON.FeatureCollection | null = null;
  private waiting = false;
  private readonly drawer: AreaDraw;

  constructor(private readonly map: MapLibreMap, private readonly fleet: DrawFleet) {
    addToEveryStyle((style) => this.addTo(style));
    this.drawer = new AreaDraw(map, fleet, (sketch) => { this.sketch = sketch; });
    bus.on("areas:map", (message) => {
      this.areas = message?.areas ?? [];
      this.data = this.areas.length === 0 ? EMPTY : {
        type: "FeatureCollection",
        features: this.areas.map((area) => ({
          type: "Feature", properties: { id: area.id }, geometry: { type: "Polygon", coordinates: [area.ring] },
        })),
      };
      this.sync();
    });
    bus.on("areas:fit", ({ bbox }) => this.fit(bbox));
  }

  layers(_zoom: number, scale: number, _ink: Ink): Layer[] {
    const layers: Layer[] = [];
    if (this.sketch && this.sketch.length > 1) {
      const shared = {
        data: [this.sketch], getPath: (path: LonLat[]) => path, widthUnits: "pixels" as const, capRounded: true,
        jointRounded: true, wrapLongitude: true, extensions: FAR_SIDE,
      };
      layers.push(
        new PathLayer<LonLat[]>({ ...shared, id: "watched-areas-sketch-edge", getWidth: 4.5 * scale, getColor: EDGE }),
        new PathLayer<LonLat[]>({ ...shared, id: "watched-areas-sketch", getWidth: 2 * scale, getColor: SKETCH }),
      );
    }
    if (this.areas.length) {
      layers.push(new TextLayer<MapArea>({
        ...SDF_TEXT, id: "watched-areas-labels", data: this.areas, getPosition: (area) => area.label,
        getText: (area) => area.name, getSize: LABEL_SIZE * scale, getColor: WHITE, fontWeight: 600,
        outlineWidth: 3, outlineColor: HALO, getTextAnchor: "middle", getAlignmentBaseline: "center",
        characterSet: "auto", extensions: FAR_SIDE,
      }));
    }
    return layers;
  }

  owns(): boolean {
    return false;
  }

  hover(): void {
    // Nothing here can be pointed at.
  }

  click(): void {
    // Nor clicked.
  }

  probe(): WatchedMapProbe {
    const map = this.map;
    let style = { source: false, fill: false, line: false };
    try {
      style = { source: !!map.getSource(AREAS_SOURCE), fill: !!map.getLayer(AREAS_FILL), line: !!map.getLayer(AREAS_LINE) };
    } catch {
      // The style is loading.
    }
    return {
      on: this.areas.length > 0,
      areas: this.areas.map((area) => {
        const us = area.ring.map((point) => point[0]);
        return { id: area.id, name: area.name, points: area.ring.length - 1, label: area.label,
          span: Math.max(...us) - Math.min(...us) };
      }),
      sketch: this.sketch ? this.sketch.length : null,
      style,
      draw: this.drawer.probe(),
    };
  }

  /** Lets go of what the camera follows and fits the area (east past 180 when it spans the line). */
  private fit(bbox: Box): void {
    if (this.fleet.following) this.fleet.letGo(true);
    this.map.stop();
    try {
      this.map.fitBounds(fitBoundsOf(bbox), { padding: FIT_PADDING, maxZoom: FIT_ZOOM_MOST, duration: FLY_MS });
    } catch (error) {
      console.warn("could not show a watched area", error);
    }
  }

  private static fillLayer(): LayerSpecification {
    return {
      id: AREAS_FILL, type: "fill", source: AREAS_SOURCE,
      paint: { "fill-color": COLOUR, "fill-opacity": FILL_OPACITY },
    } as LayerSpecification;
  }

  private static lineLayer(): LayerSpecification {
    return {
      id: AREAS_LINE, type: "line", source: AREAS_SOURCE,
      layout: { "line-join": "round" },
      paint: {
        "line-color": COLOUR, "line-opacity": 0.9,
        "line-width": ["interpolate", ["linear"], ["zoom"], 2, 1.2, 8, 2] as never,
      },
    } as LayerSpecification;
  }

  /** Every style the map builds: with the outlines while there are some. */
  private addTo(style: StyleSpecification): StyleSpecification {
    const wanted = this.data.features.length > 0;
    this.sourceData = wanted ? this.data : null;
    if (!wanted) return style;
    const layers = [...style.layers];
    const before = hazardAreasBefore(layers);
    const at = before === undefined ? layers.length : layers.findIndex((layer) => layer.id === before);
    layers.splice(at, 0, WatchedMap.fillLayer(), WatchedMap.lineLayer());
    return { ...style, sources: { ...style.sources, [AREAS_SOURCE]: { type: "geojson", data: this.data } }, layers };
  }

  /** Brings the map's own style in line with what should be drawn. */
  private sync(): void {
    const { map } = this;
    try {
      if (this.data.features.length === 0) {
        if (map.getLayer(AREAS_LINE)) map.removeLayer(AREAS_LINE);
        if (map.getLayer(AREAS_FILL)) map.removeLayer(AREAS_FILL);
        if (map.getSource(AREAS_SOURCE)) map.removeSource(AREAS_SOURCE);
        this.sourceData = null;
        return;
      }
      const source = map.getSource(AREAS_SOURCE) as GeoJSONSource | undefined;
      if (!source) map.addSource(AREAS_SOURCE, { type: "geojson", data: this.data });
      else if (this.sourceData !== this.data) void source.setData(this.data);
      this.sourceData = this.data;
      if (!map.getLayer(AREAS_FILL) || !map.getLayer(AREAS_LINE)) {
        if (map.getLayer(AREAS_LINE)) map.removeLayer(AREAS_LINE);
        if (map.getLayer(AREAS_FILL)) map.removeLayer(AREAS_FILL);
        const ids = map.getLayersOrder();
        const before = hazardAreasBefore(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
        map.addLayer(WatchedMap.fillLayer(), before);
        map.addLayer(WatchedMap.lineLayer(), before);
      }
    } catch {
      // The style is still loading: once it has, try again (the next style carries ours anyway).
      if (this.waiting) return;
      this.waiting = true;
      void this.map.once("styledata", () => {
        this.waiting = false;
        this.sync();
      });
    }
  }
}

interface Stroke {
  pointerId: number;
  target: Element;
  points: StrokePoint[];
  start: StrokePoint;
  end: StrokePoint;
  /** The longitude the pointer last stood at (wrapped), to make the next one continuous. */
  lastLng: number;
  /** The pointer jumped across a pole between two samples. */
  pole: boolean;
}

/** The drawing tool: catches the pointer on the map while an area is drawn, and says what came of it. */
class AreaDraw {
  private kind: DrawKind | null = null;
  private saved: Record<HandlerName, boolean> | null = null;
  private stroke: Stroke | null = null;
  private frame = 0;
  private swallowUntil = 0;
  private readonly container: HTMLElement;

  constructor(private readonly map: MapLibreMap, private readonly fleet: DrawFleet,
    private readonly showSketch: (sketch: LonLat[] | null) => void) {
    this.container = map.getContainer();
    bus.on("areas:draw", (ask) => {
      if (ask) this.begin(ask.kind);
      else this.end({ ok: false, why: "cancel" });
    });
    bus.on("state", (state) => { if (this.kind && state.layers.news !== true) this.end({ ok: false, why: "off" }); });
    bus.on("projection:set", () => { if (this.kind) this.end({ ok: false, why: "cancel" }); });
    bus.on("moon:inspect", ({ on }) => { if (on && this.kind) this.end({ ok: false, why: "cancel" }); });
    document.addEventListener("visibilitychange", () => { if (document.hidden) this.dropStroke(); });
    window.addEventListener("blur", () => this.dropStroke());
    // Caught on the map's own element in the capture phase: before MapLibre and deck.gl (on the canvas below it),
    // after the page's own "a press elsewhere closes it" listeners (on the document), which still run.
    this.container.addEventListener("pointerdown", this.onDown, { capture: true });
    this.container.addEventListener("pointermove", this.onMove, { capture: true });
    this.container.addEventListener("pointerup", this.onUp, { capture: true });
    this.container.addEventListener("pointercancel", this.onCancel, { capture: true });
    // A click or double-click on the map while drawing (or just after a stroke) would select, zoom or open the Moon:
    // swallowed before anything sees it. A right-click ends the drawing.
    window.addEventListener("click", this.onClick, { capture: true });
    window.addEventListener("dblclick", this.onClick, { capture: true });
    window.addEventListener("contextmenu", this.onContext, { capture: true });
    document.addEventListener("keydown", this.onKey, { capture: true });
  }

  probe(): WatchedMapProbe["draw"] {
    return { drawing: this.kind, stroke: this.stroke !== null, points: this.stroke?.points.length ?? 0,
      handlersOff: !this.map.dragPan.isEnabled() };
  }

  private begin(kind: DrawKind): void {
    if (bus.latest("moon:inspect")?.on) {
      bus.emit("areas:drawn", { ok: false, why: "moon" });
      return;
    }
    if (this.kind) this.finish();
    const map = this.map;
    const handlers = {} as Record<HandlerName, boolean>;
    for (const name of HANDLERS) handlers[name] = map[name].isEnabled();
    this.saved = handlers;
    map.stop();
    // The camera lets go of what it followed (or its next step would pull the map away), as after a drag.
    if (this.fleet.following) this.fleet.letGo(true);
    for (const name of HANDLERS) map[name].disable();
    this.kind = kind;
    this.container.dataset.drawing = kind;
  }

  /** Ends the drawing: the map as it was, and what came of it said. */
  private end(result: DrawResult): void {
    if (!this.kind) return;
    this.finish();
    bus.emit("areas:drawn", result);
  }

  private finish(): void {
    const map = this.map;
    const saved = this.saved;
    this.saved = null;
    if (saved) {
      // As they were; while the camera follows something the wheel and a pinch zoom round the middle (fleet.ts).
      const around = this.fleet.following ? { around: "center" as const } : undefined;
      for (const name of HANDLERS) {
        if (!saved[name]) continue;
        if (name === "scrollZoom") map.scrollZoom.enable(around);
        else if (name === "touchZoomRotate") map.touchZoomRotate.enable(around);
        else map[name].enable();
      }
      this.fleet.zoomHandlersReset(around !== undefined);
    }
    if (this.stroke) {
      try {
        this.stroke.target.releasePointerCapture(this.stroke.pointerId);
      } catch {
        // Already released.
      }
    }
    this.stroke = null;
    this.kind = null;
    delete this.container.dataset.drawing;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.showSketch(null);
  }

  /** The stroke stops (the window lost the pointer); the drawing stays, so that it can be drawn again. */
  private dropStroke(): void {
    if (!this.stroke) return;
    this.stroke = null;
    this.showSketch(null);
  }

  private pointAt(event: PointerEvent): { lng: number; lat: number; x: number; y: number } | null {
    const box = this.container.getBoundingClientRect();
    const x = event.clientX - box.left, y = event.clientY - box.top;
    const at = pointOnMap(this.map, x, y);
    return at ? { ...at, x, y } : null;
  }

  private readonly onDown = (event: PointerEvent): void => {
    if (!this.kind) return;
    const target = event.target;
    if (event.button !== 0 || !event.isPrimary || !(target instanceof Element)
      || !this.map.getCanvasContainer().contains(target)) return;
    event.preventDefault();
    event.stopPropagation();
    if (this.stroke) return;
    const at = this.pointAt(event);
    if (!at) return;                     // beside the ball on the globe
    const start: StrokePoint = { x: at.x, y: at.y, u: at.lng, lat: at.lat };
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Not every element takes the pointer: the moves still reach the map.
    }
    this.stroke = { pointerId: event.pointerId, target, points: [start], start, end: start, lastLng: at.lng, pole: false };
  };

  private readonly onMove = (event: PointerEvent): void => {
    const stroke = this.stroke;
    if (!this.kind || !stroke || event.pointerId !== stroke.pointerId) return;
    event.stopPropagation();
    const at = this.pointAt(event);
    if (!at) return;
    const step = wrapLon(at.lng - stroke.lastLng);
    if (Math.abs(step) > POLE_JUMP) stroke.pole = true;
    stroke.lastLng = at.lng;
    const point: StrokePoint = { x: at.x, y: at.y, u: stroke.end.u + step, lat: at.lat };
    stroke.end = point;
    if (this.kind === "freehand") {
      const last = stroke.points[stroke.points.length - 1]!;
      if (Math.hypot(point.x - last.x, point.y - last.y) >= STEP_PX && stroke.points.length < RAW_MOST) {
        stroke.points.push(point);
      }
    }
    this.sketchSoon();
  };

  private readonly onUp = (event: PointerEvent): void => {
    const stroke = this.stroke;
    if (!this.kind || !stroke || event.pointerId !== stroke.pointerId) return;
    event.stopPropagation();
    event.preventDefault();
    this.swallowUntil = performance.now() + CLICK_AFTER_MS;
    this.end(this.kind === "box" ? this.boxResult(stroke) : this.freeResult(stroke));
  };

  private readonly onCancel = (event: PointerEvent): void => {
    if (this.stroke && event.pointerId === this.stroke.pointerId) this.dropStroke();
  };

  private readonly onClick = (event: MouseEvent): void => {
    if (!this.kind && performance.now() > this.swallowUntil) return;
    if (!(event.target instanceof Node) || !this.map.getCanvasContainer().contains(event.target)) return;
    event.stopPropagation();
    event.preventDefault();
  };

  private readonly onContext = (event: MouseEvent): void => {
    if (!this.kind || !(event.target instanceof Node) || !this.container.contains(event.target)) return;
    event.stopPropagation();
    event.preventDefault();
    this.end({ ok: false, why: "cancel" });
  };

  private readonly onKey = (event: KeyboardEvent): void => {
    if (!this.kind || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    this.end({ ok: false, why: "escape" });
  };

  private sketchSoon(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const stroke = this.stroke;
      if (!stroke) return;
      if (this.kind === "box") {
        const { start, end } = stroke;
        const west = Math.min(start.u, end.u), east = Math.max(start.u, end.u);
        const south = Math.min(start.lat, end.lat), north = Math.max(start.lat, end.lat);
        this.showSketch(densify([[west, south], [east, south], [east, north], [west, north], [west, south]]));
      } else {
        this.showSketch(stroke.points.map((point) => [point.u, point.lat] as LonLat));
      }
    });
  }

  private boxResult(stroke: Stroke): DrawResult {
    const { start, end } = stroke;
    if (Math.abs(end.x - start.x) < BOX_PX_LEAST || Math.abs(end.y - start.y) < BOX_PX_LEAST) {
      return { ok: false, why: "small" };
    }
    if (stroke.pole) return { ok: false, why: "pole" };
    const made = boxFromCorners(start, end);
    return made.box ? { ok: true, shape: { box: made.box } } : { ok: false, why: made.why };
  }

  private freeResult(stroke: Stroke): DrawResult {
    const points = stroke.points;
    const xs = points.map((point) => point.x), ys = points.map((point) => point.y);
    if (points.length < FREE_POINTS_LEAST || Math.max(...xs) - Math.min(...xs) < FREE_PX_LEAST
      || Math.max(...ys) - Math.min(...ys) < FREE_PX_LEAST) return { ok: false, why: "small" };
    if (stroke.pole) return { ok: false, why: "pole" };
    const loop = simplifyLoop(closeLoop(points));
    if (!loop) return { ok: false, why: "small" };
    const why = checkShape(loop);
    if (why) return { ok: false, why };
    return { ok: true, shape: { ring: wireRing(loop) } };
  }
}
