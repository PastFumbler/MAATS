// The weather maps on the map (docs/ARCHITECTURE.md, "Weather maps"): the
// engine's colour tiles of temperature or rain, or the rain radar's pictures
// (RainViewer's, through the engine), as one MapLibre raster layer, placed
// under the first place name or border of whatever look is drawn, so that
// names and borders stay on top. Every style the map builds carries it
// (map.ts's addToEveryStyle), so a change of look keeps it, on the flat map
// and on the ball; a new step, a new run, a new radar frame or another
// opacity changes it where it is. (The wind's moving lines are drawn by
// deck.gl: wind.ts.)

import type { Map as MapLibreMap, RasterLayerSpecification, RasterSourceSpecification, RasterTileSource,
  StyleSpecification } from "maplibre-gl";

import { bus } from "./bus";
import { projectionOf } from "./globelogic";
import { addToEveryStyle } from "./map";
import {
  keepsLastPicture, OPACITY_DEFAULT, opacityOf, WX_LAYER_ID, WX_SOURCE, wxBeforeLayer, wxColour, wxLabelInk, wxTilesFor,
} from "./wxlogic";
import type { WxColour } from "./wxlogic";

interface Drawn { layer: WxColour; tiles: string; maxzoom: number; }

/** What the map draws, for the tests and the console (window.__maats.wxmaps()). */
export interface WxProbe {
  layer: WxColour; tiles: string;
  /** The last zoom of the pictures (5 for the forecast, 7 for the radar): the map enlarges those beyond. */
  maxzoom: number;
  /** The layer drawn directly above the colours (a place name or a border), or null when they are on top. */
  before: string | null;
  opacity: number; loaded: boolean;
  /** The country names' ink as drawn now (null in a style without them). */
  countryInk: string | null;
}

export class WxMapLayer {
  private drawn: Drawn | null = null;
  private opacity = OPACITY_DEFAULT / 100;
  private sourceTiles: string | null = null;
  private sourceMaxzoom: number | null = null;
  private waiting = false;
  /** The country names darkened while the colours are drawn, with the look's own ink to put back. */
  private ink: { id: string; was: string; ink: string } | null = null;

  constructor(private readonly map: MapLibreMap) {
    addToEveryStyle((style) => this.addTo(style));
    bus.on("wxmaps", () => this.update());
    bus.on("state", () => this.update());
    // The ball draws the engine's globe tiles (with their polar caps), the flat map the forecast's own.
    bus.on("projection:set", () => this.update());
  }

  probe(): WxProbe | null {
    const drawn = this.drawn;
    if (!drawn || !this.map.getLayer(WX_LAYER_ID)) return null;
    const order = this.map.getLayersOrder();
    const at = order.indexOf(WX_LAYER_ID);
    return {
      layer: drawn.layer, tiles: drawn.tiles, maxzoom: drawn.maxzoom, before: order[at + 1] ?? null,
      opacity: Number(this.map.getPaintProperty(WX_LAYER_ID, "raster-opacity")),
      loaded: this.map.isSourceLoaded(WX_SOURCE),
      countryInk: this.map.getLayer("places_country")
        ? String(this.map.getPaintProperty("places_country", "text-color")) : null,
    };
  }

  /** What should be drawn now: the map that is on, at the step the engine has ready (or the radar's newest frame). */
  private wanted(): Drawn | null {
    const layer = wxColour(bus.latest("state")?.layers);
    if (!layer) return null;
    const wx = bus.latest("wxmaps");
    if (layer === "radar") {
      // The same pictures on the ball and the flat map (radar has nothing near the poles).
      const radar = wx?.radar;
      if (radar?.on && radar.tiles) return { layer, tiles: `${location.origin}${radar.tiles}`, maxzoom: radar.maxzoom };
      // A newer frame or the index on its way: what is drawn stays; with no radar now, nothing.
      if (this.drawn?.layer === "radar" && radar?.on && (radar.loading || radar.trouble !== null)) return this.drawn;
      return null;
    }
    const shown = wx?.on ? wx.layers[layer] : undefined;
    const projection = bus.latest("projection:set") ?? projectionOf(bus.latest("state")?.settings);
    if (shown?.tiles) {
      return { layer, tiles: wxTilesFor(`${location.origin}${shown.tiles}`, projection), maxzoom: wx!.maxzoom };
    }
    // Another step or a newer run on its way: what is drawn stays until it is in (but not for a
    // step that will not come: the card says so, and the map must not show another time meanwhile).
    if (this.drawn?.layer === layer && keepsLastPicture(shown)) {
      return { ...this.drawn, tiles: wxTilesFor(this.drawn.tiles.replace(/\?globe=1$/, ""), projection) };
    }
    return null;
  }

  /** Darkens the country names over the colours where the look's own grey would vanish (wxLabelInk). */
  private inkIn(style: StyleSpecification): StyleSpecification {
    const fix = wxLabelInk(style.layers);
    this.ink = fix;
    if (!fix) return style;
    return {
      ...style,
      layers: style.layers.map((layer) => (layer.id === fix.id && layer.type === "symbol"
        ? { ...layer, paint: { ...layer.paint, "text-color": fix.ink } } : layer)),
    };
  }

  /** The same on the style already drawn (`on`), or the look's own ink back (`!on`). */
  private inkOnMap(on: boolean): void {
    const { map } = this;
    if (on && !this.ink) {
      const fix = wxLabelInk(map.getStyle().layers);
      if (fix && map.getLayer(fix.id)) {
        map.setPaintProperty(fix.id, "text-color", fix.ink);
        this.ink = fix;
      }
    } else if (!on && this.ink) {
      if (map.getLayer(this.ink.id)) map.setPaintProperty(this.ink.id, "text-color", this.ink.was);
      this.ink = null;
    }
  }

  private sourceOf(drawn: Drawn): RasterSourceSpecification {
    return { type: "raster", tiles: [drawn.tiles], tileSize: 256, minzoom: 0, maxzoom: drawn.maxzoom };
  }

  private layerOf(): RasterLayerSpecification {
    return {
      id: WX_LAYER_ID, type: "raster", source: WX_SOURCE,
      paint: { "raster-opacity": this.opacity, "raster-resampling": "linear", "raster-fade-duration": 0 },
    };
  }

  /** Every style the map builds: with the colours under its first name or border. */
  private addTo(style: StyleSpecification): StyleSpecification {
    const drawn = this.drawn;
    this.sourceTiles = drawn?.tiles ?? null;
    this.sourceMaxzoom = drawn?.maxzoom ?? null;
    this.ink = null;
    if (!drawn) return style;
    const layers = [...style.layers];
    const before = wxBeforeLayer(layers);
    layers.splice(before ? layers.findIndex((layer) => layer.id === before) : layers.length, 0, this.layerOf());
    return this.inkIn({ ...style, sources: { ...style.sources, [WX_SOURCE]: this.sourceOf(drawn) }, layers });
  }

  private update(): void {
    this.opacity = opacityOf(bus.latest("state")?.settings) / 100;
    this.drawn = this.wanted();
    this.sync();
  }

  /** Brings the map's own style in line with what should be drawn. */
  private sync(): void {
    const { map } = this;
    const drawn = this.drawn;
    try {
      let layer = map.getLayer(WX_LAYER_ID);
      let source = map.getSource(WX_SOURCE) as RasterTileSource | undefined;
      // The forecast to the radar or back: the pictures' last zoom changes with them, and only a new source has it.
      if (source && (!drawn || this.sourceMaxzoom !== drawn.maxzoom)) {
        if (layer) map.removeLayer(WX_LAYER_ID);
        map.removeSource(WX_SOURCE);
        layer = source = undefined;
        this.sourceTiles = this.sourceMaxzoom = null;
      }
      if (!drawn) {
        if (layer) map.removeLayer(WX_LAYER_ID);
        this.sourceTiles = null;
        this.inkOnMap(false);
        return;
      }
      if (!source) {
        map.addSource(WX_SOURCE, this.sourceOf(drawn));
      } else if (this.sourceTiles !== drawn.tiles) {
        source.setTiles([drawn.tiles]);
      }
      this.sourceTiles = drawn.tiles;
      this.sourceMaxzoom = drawn.maxzoom;
      if (!layer) {
        map.addLayer(this.layerOf(), wxBeforeLayer(map.getStyle().layers));
        this.inkOnMap(true);
      } else if (map.getPaintProperty(WX_LAYER_ID, "raster-opacity") !== this.opacity) {
        map.setPaintProperty(WX_LAYER_ID, "raster-opacity", this.opacity);
      }
    } catch {
      // The style is still loading: once it has, try again (the next style carries the layer anyway).
      if (this.waiting) return;
      this.waiting = true;
      void this.map.once("styledata", () => {
        this.waiting = false;
        this.sync();
      });
    }
  }
}
