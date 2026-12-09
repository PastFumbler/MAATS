// The globe's rules (docs/ARCHITECTURE.md, "Globe"): which way the map is
// drawn, the air round the ball for each look, and which side of the ball
// faces the viewer. Pure functions: tested without a browser.

import type { LayerSpecification, SkySpecification, StyleSpecification } from "maplibre-gl";

import type { Projection, Settings } from "./protocol";

/** The look drawn, or "none" while no map is installed. */
export type Look = Settings["map_style"] | "none";

/** The setting as the page takes it: anything but "globe" (an older engine sends nothing) is the flat map. */
export function projectionOf(settings: Partial<Settings> | null | undefined): Projection {
  return settings?.projection === "globe" ? "globe" : "mercator";
}

/** The other one: what the Globe button and the key G switch to. */
export function otherProjection(projection: Projection): Projection {
  return projection === "globe" ? "mercator" : "globe";
}

/** How strong MapLibre's atmosphere is round the ball at zoom 0, by look. */
export const AIR: Readonly<Record<Look, number>> = {
  ops: 0.45, dark: 0.4, light: 0.7, neon: 0.75, terrain: 0.6, seabed: 0.6, none: 0.35,
};
/** At zoom 3 the air is this share of its strength; from AIR_GONE_ZOOM on there is none. */
export const AIR_AT_3 = 0.7;
export const AIR_GONE_ZOOM = 6;

/**
 * The sky every style carries: only the atmosphere matters here (the map is
 * never tilted, so no horizon is ever in sight). It fades as the map comes
 * closer, so that it never tints what is looked at closely.
 */
export function skyFor(look: Look): SkySpecification {
  const air = AIR[look] ?? AIR.none;
  return {
    "atmosphere-blend": ["interpolate", ["linear"], ["zoom"],
      0, air, 3, Math.round(air * AIR_AT_3 * 1000) / 1000, AIR_GONE_ZOOM, 0],
  };
}

/** The Antarctic ice band of the ball (its source and its layer): see withProjection. */
export const ICE_BAND = "globe-antarctic-ice";
/** From this latitude to the edge of the map tiles (85.05 S) the ball's Antarctic is painted in the look's ice. */
export const ICE_BAND_FROM = -84.75;

/**
 * The look's ice: the "glacier" colour of the street map's landcover layer
 * (the colour Antarctica is drawn in), or null when the style has none.
 */
export function iceColourOf(layers: readonly LayerSpecification[]): string | null {
  const landcover = layers.find((layer) => layer.id === "landcover" && layer.type === "fill");
  const colour = (landcover?.paint as Record<string, unknown> | undefined)?.["fill-color"];
  if (!Array.isArray(colour) || colour[0] !== "match") return null;
  // ["match", input, label, colour, label, colour, ..., fallback]
  for (let at = 2; at < colour.length - 1; at += 2) {
    const label = colour[at];
    if ((label === "glacier" || (Array.isArray(label) && label.includes("glacier"))) && typeof colour[at + 1] === "string") {
      return colour[at + 1] as string;
    }
  }
  return null;
}

/**
 * A style as built, with the way it is drawn and its sky: so that a change of
 * look keeps the ball. On the ball a street map also gets the Antarctic ice
 * band: MapLibre fills the ball past 85.05 S by drawing out the edge of the
 * map tiles to the pole, and where the map's sea (the Ross Ice Shelf is drawn
 * as sea) touches that edge near the 180 degree line, a wedge of sea ran
 * across the ice to the pole. The band paints the last strip before the edge,
 * from ICE_BAND_FROM, in the look's ice, directly above the map's water, so
 * the pole is one even ice colour. The flat map's style is left as it was.
 */
export function withProjection(style: StyleSpecification, projection: Projection, look: Look): StyleSpecification {
  const made: StyleSpecification = { ...style, projection: { type: projection }, sky: skyFor(look) };
  const ice = iceColourOf(style.layers);
  const water = style.layers.findIndex((layer) => layer.id === "water");
  if (projection !== "globe" || ice === null || water < 0) return made;
  const band: LayerSpecification = {
    id: ICE_BAND, type: "fill", source: ICE_BAND,
    paint: { "fill-color": ice, "fill-antialias": false },
  };
  return {
    ...made,
    sources: {
      ...style.sources,
      [ICE_BAND]: {
        type: "geojson", maxzoom: 6,
        data: { type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[
          [-180, -86], [180, -86], [180, ICE_BAND_FROM], [-180, ICE_BAND_FROM], [-180, -86],
        ]] } },
      },
    },
    layers: [...style.layers.slice(0, water + 1), band, ...style.layers.slice(water + 1)],
  };
}

/** MapLibre's preset "globe" is flat from this zoom on (the ball up to 10, blended between). */
export const GLOBE_FLAT_FROM_ZOOM = 12;
/** Web Mercator's edge; MapLibre sizes the ball as if the middle never lay beyond it. */
export const MAX_VALID_LATITUDE = 85.051129;
const DEGREES = Math.PI / 180;

/**
 * Which part of the ball faces the viewer: the unit vector of the point in
 * the middle of the window, and the cosine of the angle from it to the edge
 * of what is seen. `cos` below -1 means everything is seen (the flat map).
 */
export interface Horizon { x: number; y: number; z: number; cos: number; }
export const ALL_SEEN: Horizon = Object.freeze({ x: 0, y: 0, z: 1, cos: -2 });

function unit(lon: number, lat: number): [number, number, number] {
  const across = Math.cos(lat * DEGREES);
  return [Math.sin(lon * DEGREES) * across, Math.sin(lat * DEGREES), Math.cos(lon * DEGREES) * across];
}

/**
 * The horizon of the ball as MapLibre draws it, never tilted (map.ts sets
 * maxPitch 0, so not even MapLibre's Shift+Up tilts it): its radius in
 * pixels at this zoom and middle latitude (the scale of the flat map at the
 * middle, as MapLibre keeps it: world size / 2 pi / cos(latitude)) and the
 * camera's distance from the middle of the window (0.5 / tan(fov / 2) x the
 * window's height). From the centre of the ball the camera stands at radius +
 * distance, so it sees the cap up to the angle whose cosine is radius /
 * (radius + distance).
 */
export function horizonOf(projection: Projection, lon: number, lat: number, zoom: number, heightPixels: number,
  fovDegrees: number, tileSize = 512): Horizon {
  if (projection !== "globe" || !(zoom < GLOBE_FLAT_FROM_ZOOM) || !(heightPixels > 0) || !(fovDegrees > 0)) {
    return ALL_SEEN;
  }
  const radius = tileSize * 2 ** zoom / (2 * Math.PI) / Math.cos(Math.min(Math.abs(lat), MAX_VALID_LATITUDE) * DEGREES);
  const distance = 0.5 / Math.tan(fovDegrees * DEGREES / 2) * heightPixels;
  const [x, y, z] = unit(lon, lat);
  return { x, y, z, cos: radius / (radius + distance) };
}

/** Whether a point lies on the side of the ball that faces the viewer (always, on the flat map). */
export function isNearSide(horizon: Horizon, lon: number, lat: number): boolean {
  if (horizon.cos < -1) return true;
  const [x, y, z] = unit(lon, lat);
  return x * horizon.x + y * horizon.y + z * horizon.z >= horizon.cos;
}
