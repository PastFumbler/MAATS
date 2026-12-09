// The sea floor's own layers (docs/ARCHITECTURE.md, "Seabed (Map library)"):
// the seabed pack's depths as colours (light shelf blues to the deep navy),
// their shading, and depth contours worked out in the page from the same
// depths (contours.ts, "sea": every 200 m, an index line every 1,000 m, the
// 0 m line left out: the coast is the street map's). Drawn by the Seabed look
// and, beneath the land, by the Terrain look. Pure functions of the pack and
// the switches. GEBCO's grid is not a chart: depths are for looking at.

import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";

import { contourUrl } from "../contourlogic";
import type { Pack } from "../protocol";
import { packUrl } from "./street";

export const SEABED_DEM = "seabed-dem";
export const SEABED_CONTOURS = "seabed-contours";
/** The zoom from which depth contours are drawn (and asked for): every 1,000 m to zoom 4, every 200 m from 5. */
export const SEA_CONTOURS_FROM = 3;

/**
 * The depth colours: 0 m (the land, and anything above the sea) clear, the
 * shelf's light blues, down to a deep navy at the trenches' 11,000 m.
 */
export const DEPTHS: (number | string)[] = [
  -11000, "#071634",
  -8000, "#0b2048",
  -6000, "#10305f",
  -5000, "#163f78",
  -4000, "#1f5290",
  -3000, "#2c68a8",
  -2000, "#3f80bd",
  -1000, "#5d9dcf",
  -500, "#7fb5dc",
  -200, "#9ccbe8",
  -50, "#b9dcef",
  -1, "#cfe8f4",
  0, "rgba(207, 232, 244, 0)",
];

const DEPTH_INK = "#0c2a4d";
const DEPTH_HALO = "#d6ecf6";

const every = (metres: number): ExpressionSpecification => ["==", ["%", ["get", "ele"], metres], 0];

/** The depth contours: [first zoom, last zoom (not included), every n metres]; every 1,000 m is an index line. */
export const DEPTH_BANDS: [number, number, number][] = [
  [SEA_CONTOURS_FROM, 5, 1000],
  [5, 24, 200],
];

function depthLines(): LayerSpecification[] {
  return DEPTH_BANDS.map(([from, to, step]) => ({
    id: `seabed-contours-${step}`,
    type: "line",
    source: SEABED_CONTOURS,
    "source-layer": "contours",
    minzoom: from,
    maxzoom: to,
    filter: ["all", every(step), ["<", ["get", "ele"], 0]],
    layout: { "line-join": "round" },
    paint: {
      "line-color": DEPTH_INK,
      "line-opacity": 0.4,
      "line-width": ["case", every(1000), 0.9, 0.4],
    },
  }) as LayerSpecification);
}

/** The index lines carry their depth, in metres below the sea: "-3000 m". */
export function depthLabels(): LayerSpecification[] {
  return [{
    id: "seabed-contour-labels",
    type: "symbol",
    source: SEABED_CONTOURS,
    "source-layer": "contours",
    minzoom: 4,
    filter: ["all", every(1000), ["<", ["get", "ele"], 0]],
    layout: {
      "symbol-placement": "line",
      "text-field": ["concat", ["to-string", ["get", "ele"]], " m"],
      "text-font": ["Noto Sans Regular"],
      "text-size": 10,
      "symbol-spacing": 360,
      "text-max-angle": 30,
      "text-padding": 4,
    },
    paint: { "text-color": DEPTH_INK, "text-halo-color": DEPTH_HALO, "text-halo-width": 1.4 },
  } as LayerSpecification];
}

/** The sea floor's layers under the street map's lines and names: colours, shading, and (with `contours`) the lines. */
export function depthLayers(contours: boolean): LayerSpecification[] {
  const layers: LayerSpecification[] = [
    {
      id: "seabed-depths",
      type: "color-relief",
      source: SEABED_DEM,
      paint: {
        "color-relief-color": ["interpolate", ["linear"], ["elevation"], ...DEPTHS],
        "color-relief-opacity": 1,
      },
    } as LayerSpecification,
    {
      id: "seabed-hillshade",
      type: "hillshade",
      source: SEABED_DEM,
      paint: {
        "hillshade-method": "igor",
        "hillshade-exaggeration": 0.4,
        "hillshade-shadow-color": "#06142b",
        "hillshade-highlight-color": "#e9f4fb",
        "hillshade-illumination-anchor": "map",
      },
    } as LayerSpecification,
  ];
  if (contours) layers.push(...depthLines());
  return layers;
}

/** The sea floor's sources: its depths, and (with `contours`) the depth contours made in the page. */
export function depthSources(origin: string, seabed: Pack, contours: boolean): StyleSpecification["sources"] {
  const sources: StyleSpecification["sources"] = {
    [SEABED_DEM]: { type: "raster-dem", url: packUrl(origin, seabed), encoding: "terrarium", tileSize: 512 },
  };
  if (contours) {
    sources[SEABED_CONTOURS] = {
      type: "vector", tiles: [contourUrl(seabed, true)],
      minzoom: SEA_CONTOURS_FROM, maxzoom: Math.max(SEA_CONTOURS_FROM, seabed.maxzoom),
    };
  }
  return sources;
}

/**
 * Whether a map "error" event is a tile of the sea floor that could not be
 * read or drawn (its depths or its contours), and not a tile the map gave up itself.
 */
export function seabedTileFailed(event: { sourceId?: unknown; tile?: unknown; error?: { name?: unknown } }): boolean {
  if (event.sourceId !== SEABED_DEM && event.sourceId !== SEABED_CONTOURS) return false;
  return event.tile !== undefined && event.tile !== null && event.error?.name !== "AbortError";
}
