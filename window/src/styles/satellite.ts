// The Satellite look (docs/ARCHITECTURE.md, "Satellite (Map library)"):
// photos of the whole earth from space, from a satellite pack downloaded once
// (VersaTiles' world file, zoom 0 to 9 or 10), or from the same map on the
// user's own MAATS server ("Maps from your server"), with the street map's borders
// and names on top. Zoomed in past the pack's last zoom, the photos fade into
// the Light street layers (street.ts), the only place they are drawn now. The
// file's open sea has tiles only to zoom 8: a second source on the same file,
// stopped at zoom 8, is drawn underneath, so that the open sea stays a photo
// while the land's tiles go on to 9 or 10. Pure functions of the packs and the
// page's address, tested without a browser.

import type { ExpressionSpecification, LayerSpecification, StyleSpecification } from "maplibre-gl";

import type { AnyPack, Pack } from "../protocol";
import { packSource, sharedParts, SOURCE, streetLayers } from "./street";

export const SATELLITE = "satellite";
export const SATELLITE_SEA = "satellite-sea";
/** The file's open sea has tiles only to zoom 8. */
export const SEA_MAXZOOM = 8;
/** How many zooms the photos take to fade into the street map. */
export const FADE_SPAN = 1.5;

/** Where the photos fade into the street map: from the pack's last zoom, over FADE_SPAN zooms. */
export interface Fade { from: number; to: number }

export function fadeOf(pack: Pick<Pack, "maxzoom">): Fade {
  return { from: pack.maxzoom, to: pack.maxzoom + FADE_SPAN };
}

/**
 * How the map looks at a zoom, for what is drawn over it (the ships' and
 * planes' ink): dark on the photos, light once they are half faded, at the
 * same zoom as the names switch (switchAt).
 */
export function toneAt(zoom: number, fade: Fade): "dark" | "light" {
  return zoom < fade.from + FADE_SPAN / 2 ? "dark" : "light";
}

/** White names on a dark halo over the photos; the water's names a pale blue. */
export const PHOTO_INK = "#ffffff";
export const PHOTO_HALO = "rgba(0, 0, 0, 0.75)";
export const PHOTO_WATER_INK = "#cfe6ff";
export const PHOTO_BORDER = "rgba(255, 255, 255, 0.7)";
/** Under the pictures while they load. */
export const PHOTO_GROUND = "#0b1a2b";
/** The photos' own open-sea colour: the water under a fading photo starts as it, so tile edges hardly show. */
export const PHOTO_SEA = "#324260";

const fadeOut = (fade: Fade): ExpressionSpecification => ["interpolate", ["linear"], ["zoom"], fade.from, 1, fade.to, 0];

/** A plain colour that goes from the photo's to the street map's own over the fade; anything else is left. */
function towards(photo: string, street: unknown, fade: Fade): unknown {
  return typeof street === "string" ? ["interpolate", ["linear"], ["zoom"], fade.from, photo, fade.to, street] : street;
}

/**
 * A plain colour that SWITCHES, in one move, from the photo's to the street
 * map's own halfway through the fade. Names switch text and halo together:
 * white-on-dark cross-faded into the Light look's grey-on-pale would be grey
 * on grey halfway.
 */
function switchAt(photo: string, street: unknown, fade: Fade): unknown {
  return typeof street === "string" ? ["step", ["zoom"], photo, fade.from + FADE_SPAN / 2, street] : street;
}

type Paint = Record<string, unknown>;
const paintOf = (layer: LayerSpecification): Paint => ("paint" in layer && layer.paint ? layer.paint as Paint : {});
const withPaint = (layer: LayerSpecification, paint: Paint): LayerSpecification =>
  ({ ...layer, paint: { ...paintOf(layer), ...paint } }) as LayerSpecification;

const BORDER = /^boundaries/;

/**
 * The layers of the Satellite look, bottom to top: the Light street map's
 * ground (drawn only from the fade's start: the photos hide it before), the
 * open sea's photos (zoom 8 tiles, stretched), the photos, the borders, the
 * names. The photos fade out over the fade; the ground's colours start as the
 * photos' and become the Light look's own.
 */
export function satelliteStyleLayers(fade: Fade, street: LayerSpecification[] = streetLayers("light")):
  LayerSpecification[] {
  const firstBorder = street.findIndex((layer) => BORDER.test(layer.id));
  const firstLabel = street.findIndex((layer) => layer.type === "symbol");
  const groundEnd = firstBorder >= 0 ? firstBorder : firstLabel >= 0 ? firstLabel : street.length;
  const labelStart = firstLabel >= 0 ? firstLabel : street.length;
  const ground: LayerSpecification[] = [];
  for (const layer of street.slice(0, groundEnd)) {
    if (layer.id === "background") {
      ground.push(withPaint(layer, { "background-color": towards(PHOTO_GROUND, paintOf(layer)["background-color"], fade) }));
      continue;
    }
    // Never drawn under the opaque photos; a layer that ends before the fade starts is left out.
    if (layer.maxzoom !== undefined && layer.maxzoom <= fade.from) continue;
    let one: LayerSpecification = { ...layer, minzoom: Math.max(layer.minzoom ?? 0, fade.from) };
    const paint = paintOf(layer);
    if (layer.id === "earth") one = withPaint(one, { "fill-color": towards(PHOTO_GROUND, paint["fill-color"], fade) });
    else if (layer.type === "fill" && layer.id.startsWith("water") && typeof paint["fill-color"] === "string") {
      one = withPaint(one, { "fill-color": towards(PHOTO_SEA, paint["fill-color"], fade) });
    }
    ground.push(one);
  }
  const pictures: LayerSpecification[] = [
    {
      id: SATELLITE_SEA, type: "raster", source: SATELLITE_SEA, minzoom: SEA_MAXZOOM, maxzoom: fade.to,
      paint: { "raster-opacity": fadeOut(fade) },
    },
    { id: SATELLITE, type: "raster", source: SATELLITE, maxzoom: fade.to, paint: { "raster-opacity": fadeOut(fade) } },
  ];
  const borders = street.slice(groundEnd, labelStart).map((layer) => (layer.type === "line"
    ? withPaint(layer, { "line-color": towards(PHOTO_BORDER, paintOf(layer)["line-color"], fade) }) : layer));
  const labels = street.slice(labelStart).map((layer) => {
    if (layer.type !== "symbol") return layer;
    const paint = paintOf(layer);
    if (Object.keys(paint).length === 0) return layer;
    const ink = layer.id.startsWith("water") ? PHOTO_WATER_INK : PHOTO_INK;
    const changed: Paint = {};
    if (typeof paint["text-color"] === "string") changed["text-color"] = switchAt(ink, paint["text-color"], fade);
    if (typeof paint["text-halo-color"] === "string") {
      changed["text-halo-color"] = switchAt(PHOTO_HALO, paint["text-halo-color"], fade);
    }
    return Object.keys(changed).length ? withPaint(layer, changed) : layer;
  });
  return [...ground, ...pictures, ...borders, ...labels];
}

/**
 * The Satellite look: the street map for the names, borders and the ground it fades into, the photos on one file
 * (or on one map of the user's own server).
 */
export function satelliteStyle(street: AnyPack, satellite: AnyPack, origin: string): StyleSpecification {
  const from = packSource(origin, satellite);
  return {
    version: 8,
    ...sharedParts(origin, "light"),
    sources: {
      [SOURCE]: { type: "vector", ...packSource(origin, street) },
      // Both on the one file: a source's own maxzoom wins over the file's.
      [SATELLITE]: { type: "raster", ...from, tileSize: 512, maxzoom: satellite.maxzoom },
      [SATELLITE_SEA]: { type: "raster", ...from, tileSize: 512, maxzoom: Math.min(SEA_MAXZOOM, satellite.maxzoom) },
    },
    layers: satelliteStyleLayers(fadeOf(satellite)),
  };
}

/**
 * Whether a map "error" event is a tile of the Satellite look that could not
 * be read or drawn, and not a tile the map gave up itself.
 */
export function satelliteTileFailed(event: { sourceId?: unknown; tile?: unknown; error?: { name?: unknown } }): boolean {
  if (event.sourceId !== SATELLITE && event.sourceId !== SATELLITE_SEA) return false;
  return event.tile !== undefined && event.tile !== null && event.error?.name !== "AbortError";
}
