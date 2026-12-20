// The Terrain look (docs/ARCHITECTURE.md, "Terrain"): a light street map with
// fewer roads, the terrain pack's shaded mountains, gentle height colours and
// contour lines, with the street map's names and borders on top; with a
// seabed pack (and the "Sea floor in Terrain" switch on), the sea floor's
// depths and shading in the sea ("Seabed (Map library)"). A pure function of
// the packs, the switches and the page's address.

import { layers as basemapLayers, namedFlavor } from "@protomaps/basemaps";
import type { Flavor } from "@protomaps/basemaps";
import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";

import { contourUrl } from "../contourlogic";
import type { AnyPack, Pack } from "../protocol";
import { depthLayers, depthSources } from "./depths";
import { bridgesUnderBorders, packSource, packUrl, sharedParts, SOURCE } from "./street";

export const TERRAIN_DEM = "terrain-dem";
export const TERRAIN_CONTOURS = "terrain-contours";
/** The zoom from which contour lines are drawn (and asked for). */
export const CONTOURS_FROM = 5;
/** Under 0.35: the colours stay gentle, the map under them readable. */
export const TINTS_OPACITY = 0.3;

/** Tiles of the terrain map that fail (read or drawn) before the map says it looks damaged, once. */
export const DAMAGED_AFTER = 4;

/**
 * Whether a map "error" event is a tile of the Terrain look that could not be
 * read or drawn: of its height map or its contour lines, and not a tile the
 * map gave up itself.
 */
export function terrainTileFailed(event: { sourceId?: unknown; tile?: unknown; error?: { name?: unknown } }): boolean {
  if (event.sourceId !== TERRAIN_DEM && event.sourceId !== TERRAIN_CONTOURS) return false;
  return event.tile !== undefined && event.tile !== null && event.error?.name !== "AbortError";
}

/**
 * The switches of Settings, Display (`terrain_contours`, `terrain_tints`;
 * `terrain_seabed`: the sea floor under the land, with a seabed pack; `seabed_contours`: the Seabed look's depth
 * contours). The last two: an older caller does not say, "on".
 */
export interface TerrainOptions { contours: boolean; tints: boolean; seabed?: boolean; depthContours?: boolean }

const LAND = "#f4f1e8";
const SEA = "#aac9de";
const HALO = "#f4f1e8";
const CONTOUR_INK = "#8a6a4a";

const TERRAIN_COLOURS: Partial<Flavor> = {
  background: SEA, water: SEA, earth: LAND,
  park_a: "#e3ead6", park_b: "#d7e4c9", wood_a: "#e1e9d5", wood_b: "#d3e2c6",
  scrub_a: "#e7ebd9", scrub_b: "#dfe7d0", glacier: "#ffffff", sand: "#efe9d8", beach: "#f1ead5",
  boundaries: "#7f6f86", railway: "#9a948c",
  ocean_label: "#4f6f8f", country_label: "#5a534b", state_label: "#8a8279",
  city_label: "#3d3a36", subplace_label: "#6e675f",
  city_label_halo: HALO, state_label_halo: HALO, subplace_label_halo: HALO,
  landcover: {
    grassland: "#eef0e0", farmland: "#f0efe0", forest: "#e2e9d5", scrub: "#ecedde",
    barren: "#f3eee2", urban_area: "#e9e6e0", glacier: "#ffffff",
  },
};

/** What the Terrain look (and the Seabed look) leave out of the street map: they are about the land, not the streets. */
const LEFT_OUT = /^(roads_(other|minor|minor_service|pier|oneway|labels_minor)|roads_(tunnels|bridges)_(other|minor)|roads_minor_service_casing|roads_minor_casing|buildings|address_label|pois)/;

function terrainFlavour(): Flavor {
  return { ...namedFlavor("light"), ...TERRAIN_COLOURS };
}

/** The light street map of fewer roads that the Terrain and Seabed looks draw over. */
export function lightStreetLayers(): LayerSpecification[] {
  return bridgesUnderBorders(basemapLayers(SOURCE, terrainFlavour(), { lang: "en" })
    .filter((layer) => !LEFT_OUT.test(layer.id)));
}

/** Height colours: soft greens at sea level to light browns, white on the high peaks. */
export const TINTS: (number | string)[] = [
  -50, "rgba(0, 0, 0, 0)",
  0, "#cfe3c0",
  300, "#e2e6bd",
  800, "#ead9b0",
  1500, "#ddc19a",
  2500, "#c9a98a",
  3500, "#e8e1da",
  5000, "#ffffff",
];

/** The contour bands by zoom: [first zoom, last zoom (not included), every n metres, index every m metres]. */
export const CONTOUR_BANDS: [number, number, number, number][] = [
  [CONTOURS_FROM, 7, 500, 1000],
  [7, 9, 200, 1000],
  [9, 24, 100, 500],
];

const every = (metres: number): ExpressionSpecification => ["==", ["%", ["get", "ele"], metres], 0];

function contourLines(): LayerSpecification[] {
  return CONTOUR_BANDS.map(([from, to, step, index]) => ({
    id: `terrain-contours-${step}`,
    type: "line",
    source: TERRAIN_CONTOURS,
    "source-layer": "contours",
    minzoom: from,
    maxzoom: to,
    filter: every(step),
    layout: { "line-join": "round" },
    paint: {
      "line-color": CONTOUR_INK,
      "line-opacity": 0.55,
      "line-width": ["case", every(index), 0.9, 0.45],
    },
  }) as LayerSpecification);
}

function contourLabels(): LayerSpecification[] {
  // Only the index lines carry their height: every 1,000 m before zoom 9, every 500 m from it.
  return [[8, 9, 1000], [9, 24, 500]].map(([from, to, index]) => ({
    id: `terrain-contour-labels-${index}`,
    type: "symbol",
    source: TERRAIN_CONTOURS,
    "source-layer": "contours",
    minzoom: from,
    maxzoom: to,
    filter: every(index!),
    layout: {
      "symbol-placement": "line",
      "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
      "text-font": ["Noto Sans Regular"],
      "text-size": 10,
      "symbol-spacing": 320,
      "text-max-angle": 30,
      "text-padding": 4,
    },
    paint: { "text-color": CONTOUR_INK, "text-halo-color": HALO, "text-halo-width": 1.4 },
  }) as LayerSpecification);
}

/** The land's colours (with `tints`) and shading: the terrain's layers without its contour lines. */
export function terrainLandLayers(tints: boolean): LayerSpecification[] {
  const under: LayerSpecification[] = [];
  if (tints) {
    under.push({
      id: "terrain-tints",
      type: "color-relief",
      source: TERRAIN_DEM,
      paint: {
        "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...TINTS],
        "color-relief-opacity": TINTS_OPACITY,
      },
    } as LayerSpecification);
  }
  under.push({
    id: "terrain-hillshade",
    type: "hillshade",
    source: TERRAIN_DEM,
    paint: {
      "hillshade-method": "igor",
      "hillshade-exaggeration": 0.35,
      "hillshade-shadow-color": "#5b4a3a",
      "hillshade-highlight-color": "#ffffff",
      "hillshade-illumination-anchor": "map",
    },
  } as LayerSpecification);
  return under;
}

/** The terrain's own layers, in the order they are put into the street map's. */
export function terrainLayers(options: TerrainOptions): { under: LayerSpecification[]; labels: LayerSpecification[] } {
  const under = terrainLandLayers(options.tints);
  if (options.contours) under.push(...contourLines());
  return { under, labels: options.contours ? contourLabels() : [] };
}

/**
 * The street map's layers for the Terrain look: light, fewer roads, and the
 * terrain between; with `seabed`, the sea floor's depths and shading over the
 * water (clear on the land, at 0 m), under the roads, borders and names.
 */
export function terrainStyleLayers(options: TerrainOptions, seabed = false): LayerSpecification[] {
  const street = lightStreetLayers();
  const { under, labels } = terrainLayers(options);
  // Land first, then the terrain, then the water over it (and the sea floor on the water); then roads and
  // borders; the labels last.
  const water = street.findIndex((layer) => layer.id === "water");
  const firstLabel = street.findIndex((layer) => layer.type === "symbol");
  return [
    ...street.slice(0, water),
    ...under,
    street[water]!,
    ...(seabed ? depthLayers(false) : []),
    ...street.slice(water + 1, firstLabel),
    ...labels,
    ...street.slice(firstLabel),
  ];
}

/** The Terrain look; with a seabed pack and the switch on, the sea floor under its land. */
export function terrainStyle(street: AnyPack, terrain: Pack, options: TerrainOptions, origin: string,
  seabed?: Pack): StyleSpecification {
  const withSeabed = seabed !== undefined && options.seabed !== false;
  const sources: StyleSpecification["sources"] = {
    [SOURCE]: { type: "vector", ...packSource(origin, street) },
    [TERRAIN_DEM]: { type: "raster-dem", url: packUrl(origin, terrain), encoding: "terrarium", tileSize: 512 },
    ...(withSeabed ? depthSources(origin, seabed, false) : {}),
  };
  if (options.contours) {
    // Worked out in the page from the same heights (contours.ts); with the switch off, nothing is.
    sources[TERRAIN_CONTOURS] = {
      // (A vector source's tiles are 512 pixels, as the terrain pack's are.)
      type: "vector", tiles: [contourUrl(terrain)],
      minzoom: CONTOURS_FROM, maxzoom: Math.max(CONTOURS_FROM, terrain.maxzoom),
    };
  }
  return {
    version: 8,
    ...sharedParts(origin, "light"),
    sources,
    layers: terrainStyleLayers(options, withSeabed),
  };
}
