// The four street looks (ops, dark, light, neon), all drawn from one installed
// vector pack. Moved here unchanged from map.ts (docs/ARCHITECTURE.md,
// "Terrain"): pure functions of the pack and the page's address, so that they
// can be tested without a browser.

import { layers as basemapLayers, namedFlavor } from "@protomaps/basemaps";
import type { Flavor } from "@protomaps/basemaps";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";

import type { Pack, Settings } from "../protocol";

export type StyleId = Settings["map_style"];
/** The looks drawn from the street map alone. */
export type StreetStyleId = Exclude<StyleId, "terrain" | "seabed">;

export const SOURCE = "basemap";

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
/** The only labels the ops and neon styles keep: places and waters, no roads or points of interest. */
const CLEAN_LABELS = new Set(["places_country", "places_region", "places_locality",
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

// The neon style: a bright sunset-coast postcard. Warm sand land, a deep
// tropical sea, lush green parks, hot pink motorways and white side streets.
// Bright on purpose, but the words stay legible: white places on a deep purple halo.
const NEON_SEA = "#0b5d78";
const NEON_SEA_NEAR = "#117b95";
const NEON_LAND = "#f1dfbf";
const NEON_HALO = "#3b1550";
const NEON_GREEN = "#58b96f";
const NEON_COLOURS: Partial<Flavor> = {
  background: NEON_SEA, water: NEON_SEA_NEAR, earth: NEON_LAND,
  park_a: NEON_GREEN, park_b: "#6cc47c", wood_a: "#49a862", wood_b: "#49a862",
  scrub_a: "#97cf82", scrub_b: "#97cf82", zoo: "#7bc98a",
  hospital: "#f6c6b4", school: "#f6d2b6", industrial: "#cdb7e0", military: "#c8aed8",
  pedestrian: "#f8ead2", glacier: "#fbf8f3", sand: "#f9eccb", beach: "#fcf1d3",
  aerodrome: "#e4d2f0", runway: "#a98cc4", pier: "#e6c8a4", buildings: "#f08a76",
  railway: "#8d63b4", boundaries: "#c93f97",
  ocean_label: "#c4f6ff", country_label: "#ffffff", state_label: "#ffe9f6",
  city_label: "#ffffff", subplace_label: "#ffeef8",
  city_label_halo: NEON_HALO, state_label_halo: NEON_HALO, subplace_label_halo: NEON_HALO,
  landcover: {
    grassland: "#a6d683", farmland: "#dbe09f", forest: "#58b96f", scrub: "#c3d98b",
    barren: "#efd8aa", urban_area: "#f6cbb0", glacier: "#fbf8f3",
  },
};

/** Roads by kind: motorways hot pink, main roads coral, the rest white; casings a darker shade. */
function neonRoad(key: string): string | undefined {
  if (!/^(tunnel_|bridges_)?(other|minor|link|major|highway)/.test(key)) return undefined;
  const casing = key.includes("casing");
  const tunnel = key.startsWith("tunnel_");
  if (key.includes("highway")) return casing ? "#a3135c" : tunnel ? "#f58ab5" : "#ff3d8b";
  if (key.includes("major")) return casing ? "#b9503c" : tunnel ? "#f7b79b" : "#ff8a5c";
  return casing ? "#e3cba8" : tunnel ? "#f3e9de" : "#ffffff";
}

function neonFlavour(): Flavor {
  const flavour: Flavor = { ...namedFlavor("light") };
  for (const key of Object.keys(flavour) as (keyof Flavor)[]) {
    const colour = typeof flavour[key] === "string" ? neonRoad(key) : undefined;
    if (colour) (flavour[key] as string) = colour;
  }
  return { ...flavour, ...NEON_COLOURS };
}

const BRIDGE = /^roads_bridges_/;
const BORDER = /^boundaries/;

/**
 * The bridges moved to just under the first border. The street map draws them
 * after the borders, but the weather colours and the night side of Day and
 * night go in just before the first border (`wxBeforeLayer`): bridges left
 * above would stay bright over them, as dashes where roads cross rivers.
 * Under the borders, every road lies under both. Used by every look.
 */
export function bridgesUnderBorders(layers: LayerSpecification[]): LayerSpecification[] {
  const rest = layers.filter((layer) => !BRIDGE.test(layer.id));
  const firstBorder = rest.findIndex((layer) => BORDER.test(layer.id));
  if (firstBorder < 0) return layers;
  const bridges = layers.filter((layer) => BRIDGE.test(layer.id));
  return [...rest.slice(0, firstBorder), ...bridges, ...rest.slice(firstBorder)];
}

export function streetLayers(style: StreetStyleId): LayerSpecification[] {
  if (style === "dark" || style === "light") return bridgesUnderBorders(basemapLayers(SOURCE, namedFlavor(style), { lang: "en" }));
  const neon = style === "neon";
  return bridgesUnderBorders(basemapLayers(SOURCE, neon ? neonFlavour() : opsFlavour(), { lang: "en" })
    .filter((layer) => layer.type !== "symbol" || CLEAN_LABELS.has(layer.id))
    .map((layer) => {
      const width = neon ? undefined : OPS_BORDER_WIDTHS[layer.id];
      if (layer.type !== "line" || width === undefined) return layer;
      return { ...layer, paint: { ...layer.paint, "line-width": width } };
    }));
}

/**
 * The address MapLibre reads a pack through. `?v=<size>`: a pack removed and
 * downloaded again under the same name is never read through the old file's
 * directory, which the pmtiles reader keeps.
 */
export function packUrl(origin: string, pack: Pack): string {
  return `pmtiles://${origin}/packs/${encodeURIComponent(pack.file)}?v=${pack.bytes}`;
}

/** The fonts and symbols every look shares: from /packs/assets, never from the internet. */
export function sharedParts(origin: string, symbols: "light" | "dark"): Pick<StyleSpecification, "glyphs" | "sprite"> {
  return {
    glyphs: `${origin}/packs/assets/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}/packs/assets/sprites/v4/${symbols}`,
  };
}

export function streetStyle(style: StreetStyleId, pack: Pack, origin: string): StyleSpecification {
  return {
    version: 8,
    // The ops style is a dark one, so it uses the dark symbols; neon is bright, so the light ones.
    ...sharedParts(origin, style === "light" || style === "neon" ? "light" : "dark"),
    sources: {
      [SOURCE]: { type: "vector", url: packUrl(origin, pack) },
    },
    layers: streetLayers(style),
  };
}
