// The MapLibre map: one installed vector pack, drawn in three styles built
// here. Everything it loads comes from the engine on this machine.

import { layers as basemapLayers, namedFlavor } from "@protomaps/basemaps";
import type { Flavor } from "@protomaps/basemaps";
import { addProtocol, Map as MapLibreMap, setWorkerUrl } from "maplibre-gl";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import mapLibreCss from "maplibre-gl/dist/maplibre-gl.css";
import { Protocol } from "pmtiles";

import { bus } from "./bus";
import { wrapLon } from "./motion";
import type { Pack, Settings, State } from "./protocol";

type StyleId = Settings["map_style"];

const SOURCE = "basemap";
const START_CENTRE: [number, number] = [10, 25];
const START_ZOOM = 1.6;
const MIN_ZOOM = 1;
// Deeper than any pack: beyond the pack's last zoom the map only gets coarser.
const MAX_ZOOM = 18;
const VIEW_INTERVAL_MS = 250;
const EMPTY_BACKGROUND = "#070b11";

// The operations-room colours: near-black land, deep blue-black sea, and
// everything else kept dim so that ships and planes are what stands out.
const OPS_SEA = "#050d19";
const OPS_LAND = "#10161d";
const OPS_ROAD = "#1c252f";
const OPS_HALO = "#070b11";
const OPS_COLOURS: Partial<Flavor> = {
  background: OPS_SEA, water: OPS_SEA, earth: OPS_LAND,
  park_a: "#101a1c", park_b: "#101a1c", wood_a: "#0f191b", wood_b: "#0f191b",
  scrub_a: "#11181c", scrub_b: "#11181c", zoo: "#11181c",
  hospital: "#131920", industrial: "#131920", school: "#131920", military: "#131920",
  pedestrian: "#121920", glacier: "#161e27", sand: "#13191f", beach: "#141b21",
  aerodrome: "#16202b", runway: "#2c3d50", pier: "#1c2630", buildings: "#0b1016",
  major: "#232e3a", highway: "#2b3847", railway: "#19212a", boundaries: "#2f4358",
  ocean_label: "#3b5676", country_label: "#70849a", state_label: "#43556a",
  city_label: "#7b8da1", subplace_label: "#52647a",
  city_label_halo: OPS_HALO, state_label_halo: OPS_HALO, subplace_label_halo: OPS_HALO,
  landcover: {
    grassland: "#10181c", farmland: "#10171c", forest: "#0f191b", scrub: "#11181c",
    barren: "#12171c", urban_area: "#141b23", glacier: "#161e27",
  },
};
/** The only labels the ops style keeps: places and waters, no roads or points of interest. */
const OPS_LABELS = new Set(["places_country", "places_region", "places_locality",
  "places_subplace", "water_label_ocean", "water_label_lakes", "earth_label_islands",
  "water_waterway_label"]);
const OPS_BORDER_WIDTHS: Record<string, number> = { boundaries_country: 0.6, boundaries: 0.3 };

function opsFlavour(): Flavor {
  const flavour: Flavor = { ...namedFlavor("dark") };
  for (const key of Object.keys(flavour) as (keyof Flavor)[]) {
    if (typeof flavour[key] !== "string") continue;
    // Every road, tunnel and bridge colour not named above: outlines melt into the land.
    if (key.includes("casing")) (flavour[key] as string) = OPS_LAND;
    else if (/^(tunnel|bridges)_|^(other|minor|link)/.test(key)) (flavour[key] as string) = OPS_ROAD;
  }
  return { ...flavour, ...OPS_COLOURS };
}

function styleLayers(style: StyleId): LayerSpecification[] {
  if (style !== "ops") return basemapLayers(SOURCE, namedFlavor(style), { lang: "en" });
  return basemapLayers(SOURCE, opsFlavour(), { lang: "en" })
    .filter((layer) => layer.type !== "symbol" || OPS_LABELS.has(layer.id))
    .map((layer) => {
      const width = OPS_BORDER_WIDTHS[layer.id];
      if (layer.type !== "line" || width === undefined) return layer;
      return { ...layer, paint: { ...layer.paint, "line-width": width } };
    });
}

function basemapStyle(style: StyleId, pack: Pack): StyleSpecification {
  const packs = `${location.origin}/packs`;
  return {
    version: 8,
    glyphs: `${packs}/assets/fonts/{fontstack}/{range}.pbf`,
    // The ops style is a dark one, so it uses the dark symbols.
    sprite: `${packs}/assets/sprites/v4/${style === "light" ? "light" : "dark"}`,
    sources: {
      [SOURCE]: {
        type: "vector",
        url: `pmtiles://${packs}/${encodeURIComponent(pack.file)}`,
      },
    },
    layers: styleLayers(style),
  };
}

/** What is shown when no map pack is installed: nothing to fetch at all. */
function emptyStyle(): StyleSpecification {
  return {
    version: 8,
    sources: {},
    layers: [{ id: "background", type: "background", paint: { "background-color": EMPTY_BACKGROUND } }],
  };
}

/** Refuses a style that would fetch anything from outside this machine. */
function assertLocal(style: StyleSpecification): StyleSpecification {
  for (const url of JSON.stringify(style).match(/\b(?:https?|wss?):\/\/[^"\\\s]*/g) ?? []) {
    if (!url.startsWith(`${location.origin}/`)) {
      throw new Error(`the map style points outside this machine: ${url}`);
    }
  }
  return style;
}

/** The basemap pack to draw: the deepest one installed, if any. */
function choosePack(packs: Pack[]): Pack | undefined {
  return packs.filter((pack) => pack.kind === "basemap")
    .sort((a, b) => b.maxzoom - a.maxzoom)[0];
}

/** True while the map shown is a light one, so that what is drawn over it should be dark. */
export function isLight(map: MapLibreMap): boolean {
  return map.getContainer().dataset.tone === "light";
}

/** The visible area as [west, south, east, north]; west is greater than east across the 180 degree line. */
export function viewBox(map: MapLibreMap): [number, number, number, number] {
  const bounds = map.getBounds();
  const south = Math.max(-90, bounds.getSouth()), north = Math.min(90, bounds.getNorth());
  if (bounds.getEast() - bounds.getWest() >= 360) return [-180, south, 180, north];
  return [wrapLon(bounds.getWest()), south, wrapLon(bounds.getEast()), north];
}

function addMapLibreCss(): void {
  const sheet = document.createElement("style");
  sheet.textContent = mapLibreCss;
  // First in the head, so that the interface's own stylesheet can override it.
  document.head.prepend(sheet);
}

export interface MapSide {
  map: MapLibreMap;
  /** Resolves when the first style has loaded and been drawn. */
  ready: Promise<void>;
  /** To be called when the first attempt to read the state is over, whatever came of it. */
  stateTried: () => void;
}

/**
 * Creates the map in #map. It stays blank until the state is known, then
 * shows the saved style; if the state cannot be read it shows the empty style.
 */
export function startMap(): MapSide {
  addMapLibreCss();
  setWorkerUrl(new URL("./map-worker.js", import.meta.url).href);
  addProtocol("pmtiles", new Protocol().tile);

  const map = new MapLibreMap({
    container: "map",
    center: START_CENTRE,
    zoom: START_ZOOM,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    // The picture is a flat chart: turning is allowed, tilting is not.
    pitchWithRotate: false,
    touchPitch: false,
    // The credits are in the interface's bottom strip. MapLibre's own control
    // carries links, and a link would navigate the window away to the internet.
    attributionControl: false,
  });
  const ready = new Promise<void>((resolve) => { void map.once("load", () => resolve()); });
  map.on("error", (event) => console.warn("map:", event.error?.message ?? event));

  let style: StyleId | undefined;
  let pack: Pack | undefined;
  let shown: string | undefined;
  const show = (): void => {
    const wanted = `${style ?? "ops"} ${pack?.file ?? ""}`;
    if (wanted === shown) return;
    shown = wanted;
    map.setStyle(assertLocal(pack ? basemapStyle(style ?? "ops", pack) : emptyStyle()));
    // Whatever is drawn over the map (labels, the selection ring) reads this to stay legible.
    map.getContainer().dataset.tone = pack && style === "light" ? "light" : "dark";
  };
  bus.on("state", (state: State) => {
    pack = choosePack(state.packs);
    // The saved style is taken once; after that only the user's choice changes it.
    style ??= state.settings.map_style;
    show();
  });
  bus.on("style:set", (chosen) => {
    style = chosen;
    show();
  });
  const stateTried = (): void => { if (shown === undefined) show(); };

  let viewTimer: number | undefined;
  const announceView = (): void => {
    // At most a few times a second: while an object is followed the map never rests.
    viewTimer ??= window.setTimeout(() => {
      viewTimer = undefined;
      const centre = map.getCenter();
      bus.emit("view", { bbox: viewBox(map), zoom: map.getZoom(), center: [wrapLon(centre.lng), centre.lat] });
    }, VIEW_INTERVAL_MS);
  };
  map.on("moveend", announceView);
  map.on("resize", announceView);
  void ready.then(announceView);

  return { map, ready, stateTried };
}
