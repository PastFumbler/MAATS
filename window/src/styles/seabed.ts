// The Seabed look (docs/ARCHITECTURE.md, "Seabed (Map library)"): the sea
// floor of the seabed pack (depth colours from the light shelf to the deep
// navy, its shading, and depth contours every 200 m with an index line every
// 1,000 m) on the light street map of the Terrain look; on the land the
// terrain pack's shading and height colours when one is installed, else the
// plain street map's land. The street map's borders, water lines and names lie
// on top. A pure function of the packs, the switches and the page's address.
// Depths are for looking, not for navigation.

import type { LayerSpecification, StyleSpecification } from "maplibre-gl";

import type { AnyPack, Pack } from "../protocol";
import { depthLabels, depthLayers, depthSources } from "./depths";
import { packSource, packUrl, sharedParts, SOURCE } from "./street";
import { lightStreetLayers, TERRAIN_DEM, terrainLandLayers } from "./terrain";

/** The Seabed look's switches: its depth contours (`seabed_contours`), and the land's height colours (`terrain_tints`). */
export interface SeabedOptions { contours: boolean; tints: boolean }

/**
 * The layers of the Seabed look, bottom to top: the light street map's land,
 * the terrain's colours and shading on it (with `land`), the water, the sea
 * floor on the water, then roads, borders and water lines; the depths' labels
 * under the street map's names.
 */
export function seabedStyleLayers(options: SeabedOptions, land: boolean): LayerSpecification[] {
  const street = lightStreetLayers();
  const water = street.findIndex((layer) => layer.id === "water");
  const firstLabel = street.findIndex((layer) => layer.type === "symbol");
  return [
    ...street.slice(0, water),
    ...(land ? terrainLandLayers(options.tints) : []),
    street[water]!,
    ...depthLayers(options.contours),
    ...street.slice(water + 1, firstLabel),
    ...(options.contours ? depthLabels() : []),
    ...street.slice(firstLabel),
  ];
}

export function seabedStyle(street: AnyPack, seabed: Pack, terrain: Pack | undefined, options: SeabedOptions,
  origin: string): StyleSpecification {
  const sources: StyleSpecification["sources"] = {
    [SOURCE]: { type: "vector", ...packSource(origin, street) },
    ...depthSources(origin, seabed, options.contours),
  };
  if (terrain) {
    sources[TERRAIN_DEM] = { type: "raster-dem", url: packUrl(origin, terrain), encoding: "terrarium", tileSize: 512 };
  }
  return {
    version: 8,
    ...sharedParts(origin, "light"),
    sources,
    layers: seabedStyleLayers(options, terrain !== undefined),
  };
}
