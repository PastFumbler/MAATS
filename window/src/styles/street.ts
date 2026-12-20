// The Operations look, and the Light street layers the Satellite look fades
// into (the Dark, Light and Neon looks were taken out in 0.3.26), all drawn
// from one vector pack (docs/ARCHITECTURE.md, "Terrain" and "Satellite (Map
// library)"): an installed one, or the street map of the user's own MAATS
// server ("Maps from your server"), whose tiles the engine hands over on its
// own address. Pure functions of the pack and the page's address, so that
// they can be tested without a browser.

import { layers as basemapLayers, namedFlavor } from "@protomaps/basemaps";
import type { Flavor } from "@protomaps/basemaps";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";

import type { AnyPack, Pack, Settings } from "../protocol";

export type StyleId = Settings["map_style"];
/**
 * The street layers: "ops" is the Operations look; "light" is drawn only inside
 * the Satellite look, as the street map its photos fade into at city zoom.
 */
export type StreetStyleId = "ops" | "light";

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
/** The only labels the ops style keeps: places and waters, no roads or points of interest. */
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
  if (style === "light") return bridgesUnderBorders(basemapLayers(SOURCE, namedFlavor("light"), { lang: "en" }));
  return bridgesUnderBorders(basemapLayers(SOURCE, opsFlavour(), { lang: "en" })
    .filter((layer) => layer.type !== "symbol" || CLEAN_LABELS.has(layer.id))
    .map((layer) => {
      const width = OPS_BORDER_WIDTHS[layer.id];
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

/**
 * Where a source reads a pack: a pack on this PC through its PMTiles address (packUrl); a map of the user's own
 * server (`via: "server"`) as plain tiles from the engine's own tile route (`tile_url`, on this page's address),
 * within the server map's zooms. Never an address outside this machine (map.ts assertLocal checks every style).
 */
export function packSource(origin: string, pack: AnyPack): { url: string } | { tiles: string[]; minzoom: number;
  maxzoom: number } {
  if (pack.via === "server") return { tiles: [`${origin}${pack.tile_url}`], minzoom: pack.minzoom, maxzoom: pack.maxzoom };
  return { url: packUrl(origin, pack) };
}

/** What tells one pack from another, for "is this still the same map": a file and its size, or a server's tile address. */
export function packKey(pack: AnyPack): string {
  return pack.via === "server" ? `${pack.id} ${pack.tile_url}` : `${pack.file} ${pack.bytes}`;
}

/** The fonts and symbols every look shares: from /packs/assets, never from the internet. */
export function sharedParts(origin: string, symbols: "light" | "dark"): Pick<StyleSpecification, "glyphs" | "sprite"> {
  return {
    glyphs: `${origin}/packs/assets/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}/packs/assets/sprites/v4/${symbols}`,
  };
}

export function streetStyle(style: StreetStyleId, pack: AnyPack, origin: string): StyleSpecification {
  return {
    version: 8,
    // The ops style is a dark one, so it uses the dark symbols; the Light street layers the light ones.
    ...sharedParts(origin, style === "light" ? "light" : "dark"),
    sources: {
      [SOURCE]: { type: "vector", ...packSource(origin, pack) },
    },
    layers: streetLayers(style),
  };
}
