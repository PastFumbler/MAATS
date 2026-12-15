// The From satellites layers on the map (docs/ARCHITECTURE.md, "From
// satellites"). The live clouds, the aurora and the radio fade are MapLibre
// raster layers of the map's own style, drawn from the engine's tiles
// (/space/...), above the base map and the night side, under the weather
// colours, the country outlines, the names and every marker; the volcanic
// ash areas are a fill and an outline of the style, over the countries and
// under the hazards' warnings. Every style the map builds carries them
// (map.ts's addToEveryStyle), so a change of look keeps them, on the flat
// map and on the ball. Nothing here takes the pointer from a marker: the
// rasters and the fill cannot be pointed at, and the deck layers (the fire
// hot spots, the ash labels) are an underlay of the fleet, under the tracks,
// races, hazards, ports, news, groups, cameras and places.

import type { Layer, PickingInfo } from "@deck.gl/core";
import { ScatterplotLayer, TextLayer } from "@deck.gl/layers";
import type {
  FillLayerSpecification, GeoJSONSource, LineLayerSpecification, Map as MapLibreMap, RasterLayerSpecification,
  RasterSourceSpecification, RasterTileSource, StyleSpecification,
} from "maplibre-gl";

import { api } from "./api";
import type { bus as Bus } from "./bus";
import type { Underlay } from "./fleet";
import {
  ashBefore, ashLabel, cloudPaint, FIRE_HIGH, FIRE_RIM, firePoint, fireZoomStep, frpStep, FRP_STEPS, NO_SPACE, RASTER_IDS,
  readFires, spaceBefore, thinFires,
} from "./fromspacelogic";
import type { AshArea, FireData, FirePoint, FireThinning, RasterId, SpaceAnswer } from "./fromspacelogic";
import { SDF_TEXT } from "./glyphs";
import { addToEveryStyle } from "./map";
import type { Ink } from "./palette";
import { ringLayer } from "./selection";

const ASH_SOURCE = "ash-areas";
const ASH_FILL = "ash-areas-fill";
const ASH_LINE = "ash-areas-line";

interface Raster { id: RasterId; tiles: string; maxzoom: number }

type AshCollection = { type: "FeatureCollection"; features: { type: "Feature"; id?: number; properties: { id: string };
  geometry: { type: string; coordinates: unknown } }[] };
const NO_AREAS: AshCollection = { type: "FeatureCollection", features: [] };

/** What the pointer finds on the fire layer: the hot spot's place among those drawn. */
interface FirePick { kind: "fire"; at: number }
/** An ash warning's mark and label: where it goes, its two lines. */
interface AshMark { kind: "ash"; id: string; at: [number, number]; text: string; point: boolean }

/** The hot spots as one layer: their numbers handed to the graphics card as they are (no object per hot spot). */
class FireLayer extends ScatterplotLayer<unknown> {
  static override layerName = "FireLayer";

  override getPickingInfo(params: Parameters<ScatterplotLayer<unknown>["getPickingInfo"]>[0]): PickingInfo {
    const info = super.getPickingInfo(params);
    if (info.index >= 0) (info as { object: unknown }).object = { kind: "fire", at: info.index } satisfies FirePick;
    return info;
  }
}

/** The hot spots drawn at one zoom step, ready for the graphics card. */
interface FireDrawn {
  key: string;
  thin: FireThinning;
  data: { length: number; attributes: Record<string, { value: Float32Array | Uint8Array; size: number; normalized?: boolean }> };
}

const FIRE_LAYER = "space-fires";
const ASH_MARKS = "space-ash-marks";
const ASH_LABELS = "space-ash-labels";
const ASH_MARK_COLOUR: [number, number, number, number] = [138, 122, 102, 235];
const ASH_RIM: [number, number, number, number] = [40, 30, 20, 235];
const ASH_MARK_PIXELS = 5;
const ASH_LABEL_SIZE = 12;
const HOVER_RING_PIXELS = 10;
const CHOSEN_COLOUR: [number, number, number, number] = [255, 255, 255, 245];
/** A download of the hot spots that failed is tried again after this long (the next answer may name a new one). */
const FIRES_RETRY_MS = 10_000;

/** What is drawn, for the tests and the console (window.__maats.space()). */
export interface SpaceProbe {
  clouds: { tiles: string | null; layer: boolean; opacity: number | null; maxzoom: number | null };
  aurora: { tiles: string | null; layer: boolean; opacity: number | null; maxzoom: number | null };
  radio: { tiles: string | null; layer: boolean; opacity: number | null; maxzoom: number | null };
  fires: { count: number; drawn: number; zoomStep: number | null };
  /** The ash warnings in force: their ids, their labels' two lines (joined by a line break), where each label lies. */
  ash: { ids: string[]; labels: string[]; at: [number, number][] };
  /** The style layers whose ids start with space- or ash-, bottom to top, and where the night side and the rest lie. */
  order: string[];
  /** The whole style order (the tests check what lies above and below). */
  all: string[];
}

export class SpaceMap implements Underlay {
  private answer: SpaceAnswer = NO_SPACE;
  private drawn: Raster[] = [];
  private areas: AshCollection = NO_AREAS;
  private sourceAreas: AshCollection | null = null;
  /** What the ash areas were made from: made again only when it changes (state messages come every second). */
  private areasKey = "";
  private readonly sourceTiles = new Map<RasterId, string>();
  private readonly sourceZoom = new Map<RasterId, number>();
  private waiting = false;
  /** The hot spots held (read from the engine's binary), the path they came from, the one wanted now. */
  private fires: FireData | null = null;
  private firesPath: string | null = null;
  private firesWanted: string | null = null;
  private firesAsking: AbortController | null = null;
  private firesFailedAt = -Infinity;
  private firesDrawn: FireDrawn | null = null;
  private zoomStep: number | null = null;
  /** The ash warnings' marks and labels (made again only when the warnings change). */
  private marks: AshMark[] = [];
  private hoveredId: string | null = null;
  private hoveredAt: [number, number] | null = null;
  private chosen: { id: string; at: [number, number] } | null = null;

  constructor(private readonly map: MapLibreMap, private readonly events: typeof Bus) {
    addToEveryStyle((style) => this.addTo(style));
    events.on("space", (answer) => {
      this.answer = answer;
      this.update();
    });
    events.on("state", () => this.update());
    // The look drawn decides how the clouds are painted; it is known once its style is in.
    map.on("styledata", () => this.paint());
    events.on("space:select", (selection) => {
      if (!selection) this.chosen = null;
      else if (selection.fire) this.chosen = { id: selection.id, at: [selection.fire.lon, selection.fire.lat] };
      else {
        const mark = this.marks.find((one) => one.id === selection.id);
        this.chosen = mark ? { id: mark.id, at: mark.at } : null;
      }
    });
    map.on("move", () => { if (this.hoveredId !== null) this.hover(null, 0, 0); });
  }

  // ------------------------------------------------------------------ the fleet's underlay

  layers(zoom: number, scale: number, ink: Ink, frame: number): Layer[] {
    const layers: Layer[] = [];
    const drawn = this.firesFor(zoom);
    if (drawn) {
      layers.push(new FireLayer({
        id: FIRE_LAYER, data: drawn.data as never, radiusUnits: "pixels", radiusScale: scale, billboard: true,
        stroked: true, lineWidthUnits: "pixels", getLineWidth: 1, getLineColor: [...FIRE_RIM, 200], pickable: true,
      }));
    }
    if (this.marks.length) {
      layers.push(
        new ScatterplotLayer<AshMark>({
          id: ASH_MARKS, data: this.marks, getPosition: (mark) => mark.at, radiusUnits: "pixels", billboard: true,
          getRadius: ASH_MARK_PIXELS * scale, getFillColor: ASH_MARK_COLOUR, stroked: true, lineWidthUnits: "pixels",
          getLineWidth: 1.5, getLineColor: ASH_RIM, pickable: true, updateTriggers: { getRadius: scale },
        }),
        new TextLayer<AshMark>({
          ...SDF_TEXT, id: ASH_LABELS, data: this.marks, getPosition: (mark) => mark.at, getText: (mark) => mark.text,
          getSize: ASH_LABEL_SIZE * scale, getColor: ink.label, outlineWidth: 3, outlineColor: ink.halo, fontWeight: 600,
          getTextAnchor: "middle", getAlignmentBaseline: "top", getPixelOffset: [0, (ASH_MARK_PIXELS + 3) * scale],
          lineHeight: 1.15, billboard: true, pickable: true, characterSet: "auto",
          updateTriggers: { getPixelOffset: scale, getSize: scale },
        }),
      );
    }
    if (layers.length && this.hoveredAt && this.hoveredId !== this.chosen?.id) {
      layers.push(ringLayer("space-hover-ring", this.hoveredAt[0], this.hoveredAt[1], frame, HOVER_RING_PIXELS * scale, ink.ring));
    }
    return layers;
  }

  /** The hot spot or ash warning open on its card: a white ring above the ships (never pointed at). */
  above(_zoom: number, scale: number): Layer[] {
    const chosen = this.chosen;
    if (!chosen) return [];
    return [new ScatterplotLayer<[number, number]>({
      id: "space-chosen", data: [chosen.at], getPosition: (at) => at, updateTriggers: { getPosition: chosen.id },
      radiusUnits: "pixels", billboard: true, getRadius: HOVER_RING_PIXELS * scale, filled: false, stroked: true,
      lineWidthUnits: "pixels", getLineWidth: 2, getLineColor: CHOSEN_COLOUR,
    })];
  }

  owns(layerId: string): boolean {
    return layerId === FIRE_LAYER || layerId === ASH_MARKS || layerId === ASH_LABELS;
  }

  hover(info: PickingInfo | null, pageX: number, pageY: number): void {
    const picked = info ? this.pickedOf(info) : null;
    if (!picked) {
      if (this.hoveredId === null) return;
      this.hoveredId = null;
      this.hoveredAt = null;
      this.map.getCanvas().style.cursor = "";
      this.events.emit("space:hover", null);
      return;
    }
    this.hoveredId = picked.id;
    this.hoveredAt = picked.at;
    this.map.getCanvas().style.cursor = "pointer";
    this.events.emit("space:hover", { id: picked.id, x: pageX, y: pageY, ...(picked.fire ? { fire: picked.fire } : {}) });
  }

  click(info: PickingInfo): void {
    const picked = this.pickedOf(info);
    if (!picked) return;
    this.events.emit("space:select", { id: picked.id, ...(picked.fire ? { fire: picked.fire } : {}) });
  }

  /** What a pick found: a hot spot (with its facts) or an ash warning's mark or label. */
  private pickedOf(info: PickingInfo): { id: string; at: [number, number]; fire?: FirePoint } | null {
    const object = info.object as FirePick | AshMark | undefined;
    if (!object) return null;
    if (object.kind === "ash") return { id: object.id, at: object.at };
    const drawn = this.firesDrawn;
    if (object.kind !== "fire" || !drawn || !this.fires || object.at >= drawn.thin.keep.length) return null;
    const at = drawn.thin.keep[object.at]!;
    const fire = firePoint(this.fires, at, drawn.thin.hidden[object.at]!);
    return { id: `f:${this.firesVersion()}:${at}`, at: [fire.lon, fire.lat], fire };
  }

  // ------------------------------------------------------------------ the hot spots

  private firesVersion(): string {
    return this.firesPath?.match(/(\d+)\.bin$/)?.[1] ?? "0";
  }

  /** The hot spots to draw at this zoom (thinned once per data version and zoom step), or null. */
  private firesFor(zoom: number): FireDrawn | null {
    const fires = this.fires;
    if (!fires || fires.count === 0) {
      this.zoomStep = null;
      return null;
    }
    const step = fireZoomStep(zoom);
    this.zoomStep = step;
    const key = `${this.firesPath} ${step}`;
    if (this.firesDrawn?.key === key) return this.firesDrawn;
    const thin = thinFires(fires, zoom);
    const n = thin.keep.length;
    const positions = new Float32Array(2 * n);
    const colours = new Uint8Array(4 * n);
    const radii = new Float32Array(n);
    for (let to = 0; to < n; to++) {
      const at = thin.keep[to]!;
      positions[2 * to] = fires.lonlat[2 * at]!;
      positions[2 * to + 1] = fires.lonlat[2 * at + 1]!;
      const fireStep = FRP_STEPS[frpStep(fires.frp[at]!)]!;
      colours.set(fireStep.colour, 4 * to);
      colours[4 * to + 3] = fires.flags[at]! & FIRE_HIGH ? 240 : 200;
      radii[to] = fireStep.radius;
    }
    this.firesDrawn = {
      key, thin,
      data: { length: n, attributes: {
        getPosition: { value: positions, size: 2 },
        getFillColor: { value: colours, size: 4, normalized: true },
        getRadius: { value: radii, size: 1 },
      } },
    };
    return this.firesDrawn;
  }

  /** Asks for the hot spots the engine names now (once per data version); none while the layer is off. */
  private syncFires(): void {
    const layers = this.events.latest("state")?.layers;
    const { fires } = this.answer;
    const wanted = layers?.fires === true && fires.on ? fires.data : null;
    if (wanted === null) {
      if (layers?.fires !== true || !fires.on) this.dropFires();
      return;
    }
    if (wanted === this.firesPath || wanted === this.firesWanted) return;
    if (performance.now() - this.firesFailedAt < FIRES_RETRY_MS) return;
    this.firesAsking?.abort();
    const asking = new AbortController();
    this.firesAsking = asking;
    this.firesWanted = wanted;
    api.getSpaceFires(wanted, asking.signal).then((buffer) => {
      if (this.firesWanted !== wanted) return;
      const read = readFires(buffer);
      if (!read) throw new Error("the hot spots could not be read");
      this.fires = read;
      this.firesPath = wanted;
      this.firesDrawn = null;
      this.firesWanted = null;
      this.firesAsking = null;
    }).catch((error: unknown) => {
      if (asking.signal.aborted || this.firesWanted !== wanted) return;
      // An older version (the engine moved on) or a hitch: the next answer, or a little later, asks again.
      console.warn("could not read the fire hot spots", error);
      this.firesWanted = null;
      this.firesAsking = null;
      this.firesFailedAt = performance.now();
    });
  }

  private dropFires(): void {
    this.firesAsking?.abort();
    this.firesAsking = null;
    this.firesWanted = null;
    if (this.fires === null) return;
    this.fires = null;
    this.firesPath = null;
    this.firesDrawn = null;
    this.zoomStep = null;
    if (this.chosen?.id.startsWith("f:")) this.chosen = null;
    if (this.hoveredId?.startsWith("f:")) this.hover(null, 0, 0);
  }

  /** The hot spots drawn now, where they are (for the tests: window.__maats.spaceFires()); at most `most`. */
  fireSpots(most = 50): { lon: number; lat: number; frp: number; hidden: number }[] {
    const drawn = this.firesFor(this.map.getZoom());
    if (!drawn || !this.fires) return [];
    const spots = [];
    for (let to = drawn.thin.keep.length - 1; to >= 0 && spots.length < most; to--) {
      const at = drawn.thin.keep[to]!;
      spots.push({ lon: this.fires.lonlat[2 * at]!, lat: this.fires.lonlat[2 * at + 1]!, frp: this.fires.frp[at]!,
        hidden: drawn.thin.hidden[to]! });
    }
    return spots;
  }

  // ------------------------------------------------------------------ the ash marks

  private makeMarks(areas: readonly AshArea[]): AshMark[] {
    return areas.map((area) => {
      const [first, second] = ashLabel(area);
      return { kind: "ash" as const, id: area.id, at: area.label, text: second ? `${first}\n${second}` : first,
        point: area.geometry.type === "Point" };
    });
  }

  // ------------------------------------------------------------------ the probe

  probe(): SpaceProbe {
    const { map } = this;
    const raster = (id: RasterId) => {
      const layer = Boolean(map.getLayer(id));
      return {
        tiles: this.sourceTiles.get(id) ?? null, layer,
        opacity: layer ? Number(map.getPaintProperty(id, "raster-opacity")) : null,
        maxzoom: this.sourceZoom.get(id) ?? null,
      };
    };
    const all = map.getLayersOrder();
    return {
      clouds: raster("space-clouds"), aurora: raster("space-aurora"), radio: raster("space-radio"),
      fires: {
        count: this.fires?.count ?? 0, drawn: this.fires ? this.firesFor(map.getZoom())?.thin.keep.length ?? 0 : 0,
        zoomStep: this.zoomStep,
      },
      ash: { ids: this.marks.map((mark) => mark.id), labels: this.marks.map((mark) => mark.text), at: this.marks.map((mark) => mark.at) },
      order: all.filter((id) => /^(space-|ash-)/.test(id)), all,
    };
  }

  // ------------------------------------------------------------------ what should be drawn

  private wanted(): Raster[] {
    const layers = this.events.latest("state")?.layers;
    const { clouds, aurora } = this.answer;
    const made: Raster[] = [];
    const keep = (id: RasterId, tiles: string | null, maxzoom: number, on: boolean, waiting: boolean): void => {
      if (!on) return;
      if (tiles) made.push({ id, tiles: `${location.origin}${tiles}`, maxzoom });
      else if (waiting) {
        // A newer picture on its way: what is drawn stays.
        const was = this.drawn.find((one) => one.id === id);
        if (was) made.push(was);
      }
    };
    keep("space-clouds", clouds.tiles, clouds.maxzoom, layers?.clouds === true && clouds.on,
      clouds.loading || clouds.trouble !== "");
    keep("space-aurora", aurora.tiles, aurora.maxzoom, layers?.aurora === true && aurora.on,
      aurora.loading || aurora.trouble !== "");
    keep("space-radio", aurora.radio.tiles, aurora.radio.maxzoom, layers?.aurora === true && aurora.radio.on,
      aurora.radio.loading || aurora.radio.trouble !== "");
    return made;
  }

  private wantedAreas(): AshCollection {
    const layers = this.events.latest("state")?.layers;
    const { ash } = this.answer;
    if (layers?.ash !== true || !ash.on) return NO_AREAS;
    const features = ash.areas.filter((area) => area.geometry.type !== "Point").map((area) => ({
      type: "Feature" as const, properties: { id: area.id }, geometry: area.geometry,
    }));
    return features.length ? { type: "FeatureCollection", features } : NO_AREAS;
  }

  private look(): string | undefined {
    return this.map.getContainer().dataset.look;
  }

  private sourceOf(raster: Raster): RasterSourceSpecification {
    return { type: "raster", tiles: [raster.tiles], tileSize: 256, minzoom: 0, maxzoom: raster.maxzoom };
  }

  private layerOf(id: RasterId): RasterLayerSpecification {
    const paint = id === "space-clouds" ? cloudPaint(this.look()) : { "raster-opacity": 1, "raster-brightness-max": 1 };
    return {
      id, type: "raster", source: id,
      paint: { ...paint, "raster-resampling": "linear", "raster-fade-duration": 0 },
    };
  }

  private static fillLayer(): FillLayerSpecification {
    return { id: ASH_FILL, type: "fill", source: ASH_SOURCE, paint: { "fill-color": "#8a7a66", "fill-opacity": 0.35 } };
  }

  private static lineLayer(): LineLayerSpecification {
    return {
      id: ASH_LINE, type: "line", source: ASH_SOURCE,
      paint: { "line-color": "#5a4a3a", "line-width": 1.5, "line-dasharray": [2, 1] },
    };
  }

  /** Every style the map builds: with the pictures and the ash areas where they go. */
  private addTo(style: StyleSpecification): StyleSpecification {
    this.sourceTiles.clear();
    this.sourceZoom.clear();
    this.sourceAreas = null;
    let layers = [...style.layers];
    const sources = { ...style.sources };
    if (this.drawn.length) {
      const before = spaceBefore(layers);
      const at = before ? layers.findIndex((layer) => layer.id === before) : layers.length;
      layers.splice(at, 0, ...this.drawn.map((raster) => this.layerOf(raster.id)));
      for (const raster of this.drawn) {
        sources[raster.id] = this.sourceOf(raster);
        this.sourceTiles.set(raster.id, raster.tiles);
        this.sourceZoom.set(raster.id, raster.maxzoom);
      }
    }
    if (this.areas.features.length) {
      const before = ashBefore(layers);
      const at = before ? layers.findIndex((layer) => layer.id === before) : layers.length;
      layers = [...layers.slice(0, at), SpaceMap.fillLayer(), SpaceMap.lineLayer(), ...layers.slice(at)];
      sources[ASH_SOURCE] = { type: "geojson", data: this.areas as never };
      this.sourceAreas = this.areas;
    }
    return { ...style, sources, layers };
  }

  private update(): void {
    this.drawn = this.wanted();
    const on = this.events.latest("state")?.layers.ash === true;
    const key = `${on} ${this.answer.ash.on} ${this.answer.ash.areas.map((area) => area.id).join(",")}`;
    if (key !== this.areasKey) {
      this.areasKey = key;
      this.areas = this.wantedAreas();
      this.marks = on && this.answer.ash.on ? this.makeMarks(this.answer.ash.areas) : [];
      if (this.chosen && this.chosen.id.startsWith("a:") && !this.marks.some((mark) => mark.id === this.chosen!.id)) this.chosen = null;
      if (this.hoveredId?.startsWith("a:") && !this.marks.some((mark) => mark.id === this.hoveredId)) this.hover(null, 0, 0);
    }
    this.syncFires();
    this.sync();
  }

  /** The clouds' paint for the look drawn now (a change of look builds a new style with the old look's numbers). */
  private paint(): void {
    const { map } = this;
    if (!map.getLayer("space-clouds")) return;
    const wanted = cloudPaint(this.look());
    try {
      for (const [property, value] of Object.entries(wanted) as [keyof typeof wanted, number][]) {
        if (map.getPaintProperty("space-clouds", property) !== value) map.setPaintProperty("space-clouds", property, value);
      }
    } catch {
      // The style is changing: the next styledata paints it.
    }
  }

  /** Brings the map's own style in line with what should be drawn. */
  private sync(): void {
    const { map } = this;
    try {
      const wantedIds = this.drawn.map((raster) => raster.id);
      const present = RASTER_IDS.filter((id) => map.getLayer(id));
      const zoomMoved = this.drawn.some((raster) => this.sourceZoom.has(raster.id)
        && this.sourceZoom.get(raster.id) !== raster.maxzoom);
      if (present.join() !== wantedIds.join() || zoomMoved) {
        // Off, on, or another order: every picture layer out, then the wanted ones back in order.
        for (const id of present) map.removeLayer(id);
        for (const id of RASTER_IDS) {
          const keepSource = wantedIds.includes(id) && !zoomMoved;
          if (!keepSource && map.getSource(id)) {
            map.removeSource(id);
            this.sourceTiles.delete(id);
            this.sourceZoom.delete(id);
          }
        }
        const ids = map.getLayersOrder();
        const before = spaceBefore(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
        for (const raster of this.drawn) {
          this.sourceFor(raster);
          map.addLayer(this.layerOf(raster.id), before);
        }
      } else {
        for (const raster of this.drawn) this.sourceFor(raster);
      }
      this.syncAreas();
    } catch {
      // The style is still loading: once it has, try again (the next style carries the layers anyway).
      if (this.waiting) return;
      this.waiting = true;
      void this.map.once("styledata", () => {
        this.waiting = false;
        this.sync();
      });
    }
  }

  private sourceFor(raster: Raster): void {
    const { map } = this;
    const source = map.getSource(raster.id) as RasterTileSource | undefined;
    if (!source) map.addSource(raster.id, this.sourceOf(raster));
    else if (this.sourceTiles.get(raster.id) !== raster.tiles) source.setTiles([raster.tiles]);
    this.sourceTiles.set(raster.id, raster.tiles);
    this.sourceZoom.set(raster.id, raster.maxzoom);
  }

  private syncAreas(): void {
    const { map } = this;
    const wanted = this.areas.features.length > 0;
    if (!wanted) {
      if (map.getLayer(ASH_LINE)) map.removeLayer(ASH_LINE);
      if (map.getLayer(ASH_FILL)) map.removeLayer(ASH_FILL);
      if (map.getSource(ASH_SOURCE)) map.removeSource(ASH_SOURCE);
      this.sourceAreas = null;
      return;
    }
    const source = map.getSource(ASH_SOURCE) as GeoJSONSource | undefined;
    if (!source) map.addSource(ASH_SOURCE, { type: "geojson", data: this.areas as never });
    else if (this.sourceAreas !== this.areas) void source.setData(this.areas as never);
    this.sourceAreas = this.areas;
    if (!map.getLayer(ASH_FILL) || !map.getLayer(ASH_LINE)) {
      if (map.getLayer(ASH_LINE)) map.removeLayer(ASH_LINE);
      if (map.getLayer(ASH_FILL)) map.removeLayer(ASH_FILL);
      const ids = map.getLayersOrder();
      const before = ashBefore(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
      map.addLayer(SpaceMap.fillLayer(), before);
      map.addLayer(SpaceMap.lineLayer(), before);
    }
  }
}
