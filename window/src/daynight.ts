// Day and night on the map (docs/ARCHITECTURE.md, "Day and night"): the side
// of the world where it is night, gently darkened in a deep blue-black, with
// a soft twilight band along the line between day and night, and the city
// lights glowing on the dark side, as Google Earth shows it.
//
// Both are layers of the map's own style (every style the map builds carries
// them: map.ts's addToEveryStyle), placed under the weather colours and under
// the first place name or border, so names and borders stay on top; the
// fleet's deck.gl overlay (ships, planes, wind, news, cameras) is drawn over
// the whole map, so nothing the app tracks is ever hidden or tinted.
//
// - The night side is a raster source whose tiles the page makes itself: a
//   MapLibre protocol ("daynight://<minute>/{z}/{x}/{y}") answers each tile
//   with a picture worked out in the page (sunlogic.ts shadeTile: the night's
//   colour, its opacity how far the sun is below the horizon at each pixel;
//   256 pixels across for the whole world, 64 from zoom 2 on: shadePixels),
//   handed over as an ImageBitmap: no address is fetched, no blob: or data:
//   URL is made, so the page's policy does not change. Tiles up to zoom 4
//   (the band is hundreds of kilometres wide; closer in the map enlarges
//   them smoothly). Being map tiles, they are drawn on the flat map and its
//   world copies and on the ball alike, across the 180 degree line, with the
//   ball's far side hidden and its poles filled by the map itself.
// - The lights are a GeoJSON circle layer: the larger towns of the place
//   lists on this PC (GET /api/lights), each a soft warm glow sized by its
//   people, only where the sun is down, fading in through the twilight. They
//   fade out as the map comes closer (sunlogic.ts lightsFade: full up to zoom
//   5, gone from zoom 8): far off they read as glowing cities, close in they
//   would be blotches over the towns. Only the lights fade: the night side
//   stays shaded at every zoom. The fade is in the layer's colour (its
//   alpha, by zoom), so the map does it as it draws, with no work per frame.
//
// Nothing is worked out per frame. Once a minute (or when the weather card's
// chosen time changes) the tile address names the new minute, so the map
// asks for its tiles again (keeping the old ones on show meanwhile), and the
// lights that glow are worked out again.

import { addProtocol } from "maplibre-gl";
import type {
  CircleLayerSpecification, GeoJSONSource, Map as MapLibreMap, RasterLayerSpecification, RasterSourceSpecification,
  RasterTileSource, StyleSpecification,
} from "maplibre-gl";

import { bus } from "./bus";
import {
  cleanLights, glowingLights, LIGHTS_GONE_AT_ZOOM, lightsFade, lightsFadeStops, minuteOf, nightLook, nightShare, shadePixels, shadeTile,
  shadingTime, subsolar, sunAltitude, sunOf,
} from "./sunlogic";
import type { Light, Sun } from "./sunlogic";
import { addToEveryStyle } from "./map";
import { nightBefore } from "./fromspacelogic";
import { WX_LAYER_ID, wxForecastOn } from "./wxlogic";

export const SHADE_ID = "daynight-shade";
export const LIGHTS_ID = "daynight-lights";
const PROTOCOL = "daynight";
const TILE_SIZE = 256;
const TILE_MAXZOOM = 4;
const MINUTE_MS = 60_000;
/** The lights' colour: a warm sodium glow (#ffcf7a), its alpha the fade with the zoom. */
const LIGHTS_RGB = "255, 207, 122";

/** What is drawn, for the tests and the console (window.__maats.daynight.probe()). */
export interface DayNightProbe {
  on: boolean;
  /** The moment drawn (milliseconds since 1970), its minute, and whether it is now or the weather card's time. */
  ms: number; minute: number; follows: "now" | "weather";
  /** The point under the sun at that minute. */
  sun: { lon: number; lat: number };
  /** The night side's tile address, or null while it is off; its opacity at full night and its colour's brightness. */
  tiles: string | null; opacity: number; brightness: number;
  /** Tiles made since the page opened, and how long one took on average (milliseconds). */
  tilesMade: number; tileMs: number;
  /** The lights: from which lists, how many held, how many glow now. */
  lists: "full" | "fake" | "none" | "loading" | "failed"; held: number; glowing: number;
  /** How much of the lights' glow is left at the map's zoom now (1 far off, 0 close in: sunlogic.ts lightsFade). */
  lightsFade: number;
  /** The map's layers in their order, ours marked: where the shade and the lights lie. */
  order: { shade: number; lights: number; wx: number; firstName: number; firstBorder: number };
  /** Whether the clock is a test's (window.__maats.daynight.clock). */
  testClock: boolean;
}

/** Counted by the protocol for the probe. */
const made = { tiles: 0, ms: 0 };
let protocolAdded = false;

/** The map's tiles of the night side: worked out here, from the minute in their address. */
function addTileProtocol(): void {
  if (protocolAdded) return;
  protocolAdded = true;
  addProtocol(PROTOCOL, async (params) => {
    const found = /^daynight:\/\/(\d+)\/(\d+)\/(\d+)\/(\d+)$/.exec(params.url);
    if (!found) throw new Error(`not a tile of the night side: ${params.url}`);
    const [minute, z, x, y] = found.slice(1).map(Number) as [number, number, number, number];
    if (z > TILE_MAXZOOM || x >= 2 ** z || y >= 2 ** z) throw new Error(`no such tile: ${params.url}`);
    const started = performance.now();
    // A smaller picture than the tile (shadePixels): the map stretches it smoothly.
    const size = shadePixels(z);
    const pixels = new ImageData(size, size);
    shadeTile(sunOf(subsolar(minute * MINUTE_MS)), z, x, y, size, pixels.data);
    const bitmap = await createImageBitmap(pixels, { premultiplyAlpha: "premultiply" });
    made.tiles++;
    made.ms += performance.now() - started;
    return { data: bitmap };
  });
}

export class DayNight {
  private on = false;
  private minute = -1;
  private ms = 0;
  private follows: "now" | "weather" = "now";
  private sun: Sun = sunOf(subsolar(0));
  private look: string | undefined;
  private clock: number | null = null;
  private timer: number | undefined;
  private lights: Light[] = [];
  private lists: "full" | "fake" | "none" | "loading" | "failed" = "loading";
  private asked = false;
  private glowing = 0;
  /** The lights that glow now, as the map's source takes them; the same object until they change. */
  private lightsData: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: [] };
  private sourceTiles: string | null = null;
  private sourceLights: GeoJSON.FeatureCollection | null = null;
  private waiting = false;
  private said = "";

  constructor(private readonly map: MapLibreMap) {
    addTileProtocol();
    addToEveryStyle((style) => this.addTo(style));
    bus.on("state", () => this.update());
    bus.on("daynight:set", () => this.update());
    bus.on("wxmaps", () => this.update());
    bus.on("map:look", ({ style }) => {
      this.look = style;
      this.sync();
    });
  }

  // ----------------------------------------------------------------- outside

  /** A test's clock (milliseconds since 1970), or null for the real one. */
  setClock(ms: number | null): void {
    this.clock = ms;
    this.update();
  }

  /** How dark the night side is drawn at a place now (0 day to 1 full night), as the tiles are made. */
  nightAt(lon: number, lat: number): number {
    return nightShare(sunAltitude(this.sun, lon, lat));
  }

  probe(): DayNightProbe {
    let order = { shade: -1, lights: -1, wx: -1, firstName: -1, firstBorder: -1 };
    try {
      const ids = this.map.getLayersOrder();
      order = {
        shade: ids.indexOf(SHADE_ID), lights: ids.indexOf(LIGHTS_ID), wx: ids.indexOf(WX_LAYER_ID),
        firstName: ids.findIndex((id) => this.map.getLayer(id)?.type === "symbol"),
        firstBorder: ids.findIndex((id) => /^boundaries/.test(id)),
      };
    } catch {
      // No style yet.
    }
    const point = subsolar(this.minute * MINUTE_MS);
    return {
      on: this.on, ms: this.ms, minute: this.minute, follows: this.follows,
      sun: { lon: point.lon, lat: point.lat },
      tiles: this.on ? this.tileAddress() : null, ...nightLook(this.look),
      tilesMade: made.tiles, tileMs: made.tiles ? made.ms / made.tiles : 0,
      lists: this.lists, held: this.lights.length, glowing: this.glowing, lightsFade: lightsFade(this.map.getZoom()),
      order, testClock: this.clock !== null,
    };
  }

  // ------------------------------------------------------------------ inside

  private wanted(): boolean {
    return bus.latest("daynight:set") ?? bus.latest("state")?.settings.daynight === true;
  }

  private tileAddress(): string {
    return `${PROTOCOL}://${this.minute}/{z}/{x}/{y}`;
  }

  /** The moment to draw: the weather card's chosen time while a forecast map is on and a later step is chosen, else now. */
  private when(): { ms: number; follows: "now" | "weather" } {
    const wx = bus.latest("wxmaps");
    const ahead = wx?.ahead ?? 0;
    return shadingTime(this.clock ?? Date.now(), {
      forecastOn: wxForecastOn(bus.latest("state")?.layers) && wx?.on === true,
      ahead, valid: wx?.steps.find((step) => step.ahead === ahead)?.valid ?? null,
    });
  }

  /** Follows the switch, the clock and the weather card's time. */
  private update(): void {
    const on = this.wanted();
    if (!on) {
      if (this.on) {
        this.on = false;
        window.clearTimeout(this.timer);
        this.timer = undefined;
        this.sync();
      }
      this.tell();
      return;
    }
    if (!this.on) {
      this.on = true;
      this.minute = -1;
      this.fetchLights();
      this.tick();
    }
    const { ms, follows } = this.when();
    this.ms = ms;
    const minute = minuteOf(ms);
    if (minute !== this.minute || follows !== this.follows) {
      this.minute = minute;
      this.follows = follows;
      this.sun = sunOf(subsolar(minute * MINUTE_MS));
      this.glow();
    }
    this.sync();
    this.tell();
  }

  /** Once a minute, just after the minute turns, while it is on. */
  private tick(): void {
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (!this.on) return;
      if (this.lists === "failed") this.fetchLights();
      this.update();
      this.tick();
    }, MINUTE_MS - (Date.now() % MINUTE_MS) + 50);
  }

  /** The city lights, asked for once (after a failure, again at each minute while on, until read). */
  private fetchLights(): void {
    if (this.asked) return;
    this.asked = true;
    this.lists = "loading";
    void (async () => {
      try {
        const answer = await fetch(`${location.origin}/api/lights`);
        if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
        const { lists, lights } = cleanLights(await answer.json());
        this.lights = lights;
        this.lists = lists;
        this.glow();
        this.sync();
        this.tell();
      } catch (error) {
        console.warn("could not read the city lights", error);
        this.asked = false;
        this.lists = "failed";
        this.tell();
      }
    })();
  }

  /** The lights that glow at the minute drawn. */
  private glow(): void {
    const glowing = glowingLights(this.sun, this.lights);
    this.glowing = glowing.length;
    this.lightsData = {
      type: "FeatureCollection",
      features: glowing.map(({ light, glow }) => ({
        type: "Feature", properties: { p: light[2], g: glow },
        geometry: { type: "Point", coordinates: [light[0], light[1]] },
      })),
    };
  }

  /** Tells the interface what is drawn (the switch's tooltip, the weather card), when that changes. */
  private tell(): void {
    const lights = this.lists === "loading" || this.lists === "none" || this.lists === "failed" ? this.lists : "on";
    const shown = { on: this.on, ms: this.on ? this.minute * MINUTE_MS : 0, follows: this.follows, lights } as const;
    const key = JSON.stringify(shown);
    if (key === this.said) return;
    this.said = key;
    bus.emit("daynight:shown", shown);
  }

  private shadeSource(): RasterSourceSpecification {
    return { type: "raster", tiles: [this.tileAddress()], tileSize: TILE_SIZE, minzoom: 0, maxzoom: TILE_MAXZOOM };
  }

  private shadeLayer(): RasterLayerSpecification {
    return {
      id: SHADE_ID, type: "raster", source: SHADE_ID,
      paint: {
        "raster-opacity": nightLook(this.look).opacity, "raster-brightness-max": nightLook(this.look).brightness,
        "raster-resampling": "linear", "raster-fade-duration": 0,
      },
    };
  }

  private lightsLayer(): CircleLayerSpecification {
    // Sized by the square root of the people (an area as their number), growing as the map comes closer;
    // at the whole world only the bigger cities, more of the smaller ones closer in; fading out from zoom 5,
    // gone at 8 (the colour's alpha: sunlogic.ts lightsFadeStops).
    const size = ["sqrt", ["/", ["get", "p"], 100_000]];
    const glow = ["get", "g"];
    return {
      // Not drawn at all from where they are gone (up to 20,000 circles, each wholly see-through there).
      id: LIGHTS_ID, type: "circle", source: LIGHTS_ID, maxzoom: LIGHTS_GONE_AT_ZOOM,
      paint: {
        "circle-color": ["interpolate", ["linear"], ["zoom"],
          ...lightsFadeStops().flatMap(([zoom, left]) => [zoom, `rgba(${LIGHTS_RGB}, ${left})`])] as never,
        "circle-blur": 1,
        "circle-pitch-alignment": "map",
        "circle-radius": ["interpolate", ["exponential", 1.6], ["zoom"],
          1, ["*", 1.6, size], 4, ["*", 3.4, size], 7, ["*", 12, size], 10, ["*", 40, size]] as never,
        "circle-opacity": ["interpolate", ["linear"], ["zoom"],
          1, ["*", glow, ["case", [">=", ["get", "p"], 400_000], 0.95, [">=", ["get", "p"], 100_000], 0.4, 0]],
          4, ["*", glow, ["case", [">=", ["get", "p"], 100_000], 0.95, 0.5]],
          7, ["*", glow, 0.9], 10, ["*", glow, 0.6], 13, ["*", glow, 0.25]] as never,
      },
    };
  }

  /** Where ours go: under the From satellites pictures and the weather colours when they are drawn, else under the
   *  first place name or border (fromspacelogic.ts nightBefore). */
  private static beforeIn(layers: readonly { id: string; type: string }[]): string | undefined {
    return nightBefore(layers);
  }

  /** Every style the map builds: with the night side and the lights, while Day and night is on. */
  private addTo(style: StyleSpecification): StyleSpecification {
    this.sourceTiles = this.on ? this.tileAddress() : null;
    this.sourceLights = this.on ? this.lightsData : null;
    if (!this.on) return style;
    const layers = [...style.layers];
    const before = DayNight.beforeIn(layers);
    const at = before === undefined ? layers.length : layers.findIndex((layer) => layer.id === before);
    layers.splice(at, 0, this.shadeLayer(), this.lightsLayer());
    return {
      ...style,
      sources: { ...style.sources, [SHADE_ID]: this.shadeSource(), [LIGHTS_ID]: { type: "geojson", data: this.lightsData } },
      layers,
    };
  }

  /** Brings the map's own style in line with what should be drawn. */
  private sync(): void {
    const { map } = this;
    try {
      if (!this.on) {
        if (map.getLayer(LIGHTS_ID)) map.removeLayer(LIGHTS_ID);
        if (map.getLayer(SHADE_ID)) map.removeLayer(SHADE_ID);
        if (map.getSource(LIGHTS_ID)) map.removeSource(LIGHTS_ID);
        if (map.getSource(SHADE_ID)) map.removeSource(SHADE_ID);
        this.sourceTiles = null;
        this.sourceLights = null;
        return;
      }
      const tiles = this.tileAddress();
      const shade = map.getSource(SHADE_ID) as RasterTileSource | undefined;
      if (!shade) map.addSource(SHADE_ID, this.shadeSource());
      else if (this.sourceTiles !== tiles) shade.setTiles([tiles]);
      this.sourceTiles = tiles;
      const lights = map.getSource(LIGHTS_ID) as GeoJSONSource | undefined;
      if (!lights) map.addSource(LIGHTS_ID, { type: "geojson", data: this.lightsData });
      else if (this.sourceLights !== this.lightsData) void lights.setData(this.lightsData);
      this.sourceLights = this.lightsData;
      if (!map.getLayer(SHADE_ID) || !map.getLayer(LIGHTS_ID)) {
        if (map.getLayer(LIGHTS_ID)) map.removeLayer(LIGHTS_ID);
        if (map.getLayer(SHADE_ID)) map.removeLayer(SHADE_ID);
        const ids = map.getLayersOrder();
        const before = DayNight.beforeIn(ids.map((id) => ({ id, type: map.getLayer(id)?.type ?? "" })));
        map.addLayer(this.shadeLayer(), before);
        map.addLayer(this.lightsLayer(), before);
      } else {
        const { opacity, brightness } = nightLook(this.look);
        if (map.getPaintProperty(SHADE_ID, "raster-opacity") !== opacity) map.setPaintProperty(SHADE_ID, "raster-opacity", opacity);
        if (map.getPaintProperty(SHADE_ID, "raster-brightness-max") !== brightness) {
          map.setPaintProperty(SHADE_ID, "raster-brightness-max", brightness);
        }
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
