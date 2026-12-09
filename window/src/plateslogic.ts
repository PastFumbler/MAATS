// The tectonic plates' plain rules (docs/ARCHITECTURE.md, "Tectonic plates
// (Map library)"), tested without a browser: the layers that draw the plates'
// boundaries by kind and their names, where they go in a look's layers, and
// the words. The file itself is the engine's (tools/make_plates.py wrote it
// from Peter Bird's PB2002): lines with `kind` (ridge, trench, transform,
// convergent) and points with `kind: "plate"` and `name`.

import type { ExpressionSpecification, LayerSpecification } from "maplibre-gl";

import type { Pack } from "./protocol";

export const PLATES_SOURCE = "plates";
/** Every layer of the plates, bottom to top. */
export const PLATE_LAYERS = [
  "plates-convergent", "plates-transform", "plates-ridge", "plates-trench", "plates-teeth", "plates-names",
] as const;
/** The plates' names are drawn up to this zoom: past it the street map's own names take over. */
export const NAMES_TO_ZOOM = 5;

export const PLATES_WORDS = "Where the earth's plates meet: spreading ridges (solid red), trenches (purple, teeth on "
  + "the side of the plate on top), transform faults (dotted) and other collisions (orange dashes), with the plates' "
  + "names. Over every look.";
export const PLATES_NEED_WORDS = "Needs the Tectonic plates map: download it in Data → Map library.";
export const PLATES_ON_WORDS = "Tectonic plates on";
export const PLATES_OFF_WORDS = "Tectonic plates off";

/** What the key E says on the map (the switch is mostly out of sight); without the map, where to get it. */
export function platesKeyWords(on: boolean, installed: boolean): string {
  if (on && !installed) return PLATES_NEED_WORDS;
  return on ? PLATES_ON_WORDS : PLATES_OFF_WORDS;
}

/** The line under the switch: nothing while it is off or drawn; where to get the map when it is missing. */
export function platesStateWords(on: boolean, installed: boolean): string {
  return on && !installed ? PLATES_NEED_WORDS : "";
}

/** The address of the plates' file: this PC's own, through the engine (its size marks a new download). */
export function platesUrl(origin: string, pack: Pick<Pack, "file" | "bytes">): string {
  return `${origin}/packs/${encodeURIComponent(pack.file)}?v=${pack.bytes}`;
}

const kind = (name: string): ExpressionSpecification => ["==", ["get", "kind"], name];

/** The colours of the lines: the same on every look (strong enough on the dark ones and the light ones). */
export const PLATE_INK = {
  ridge: "#e2343b", trench: "#8e3fc0", transform: "#2f9a8f", convergent: "#e08a26",
  name: "#b0303a", halo: "rgba(255, 255, 255, 0.85)",
} as const;

/**
 * The plates' layers: each kind of boundary its own line (a ridge solid red,
 * a trench solid purple with short teeth on its left, the side of the plate
 * on top: tools/make_plates.py turns every trench that way; a transform fault
 * dotted; any other collision orange dashes), and the plates' names at the
 * low zooms, always drawn, over whatever name is there.
 */
export function plateLayers(): LayerSpecification[] {
  const width: ExpressionSpecification = ["interpolate", ["linear"], ["zoom"], 1, 1.1, 6, 2.2];
  return [
    {
      id: "plates-convergent", type: "line", source: PLATES_SOURCE, filter: kind("convergent"),
      layout: { "line-join": "round" },
      paint: { "line-color": PLATE_INK.convergent, "line-width": width, "line-dasharray": [3, 2] },
    },
    {
      id: "plates-transform", type: "line", source: PLATES_SOURCE, filter: kind("transform"),
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": PLATE_INK.transform, "line-width": width, "line-dasharray": [0.1, 2] },
    },
    {
      id: "plates-ridge", type: "line", source: PLATES_SOURCE, filter: kind("ridge"),
      layout: { "line-join": "round" },
      paint: { "line-color": PLATE_INK.ridge, "line-width": width },
    },
    {
      id: "plates-trench", type: "line", source: PLATES_SOURCE, filter: kind("trench"),
      layout: { "line-join": "round" },
      paint: { "line-color": PLATE_INK.trench, "line-width": width },
    },
    {
      // The teeth: short thick dashes just off the line, on its left (a negative offset).
      id: "plates-teeth", type: "line", source: PLATES_SOURCE, filter: kind("trench"),
      paint: {
        "line-color": PLATE_INK.trench, "line-width": ["interpolate", ["linear"], ["zoom"], 1, 2.5, 6, 4.5],
        "line-offset": ["interpolate", ["linear"], ["zoom"], 1, -2, 6, -3.5], "line-dasharray": [0.6, 1.6],
      },
    },
    {
      id: "plates-names", type: "symbol", source: PLATES_SOURCE, filter: kind("plate"), maxzoom: NAMES_TO_ZOOM,
      layout: {
        "text-field": ["get", "name"], "text-font": ["Noto Sans Regular"],
        "text-size": ["interpolate", ["linear"], ["zoom"], 1, 10, 4, 13],
        "text-letter-spacing": 0.08, "text-transform": "uppercase", "text-max-width": 8, "text-padding": 6,
        // Always drawn while the switch is on, and never in the way: the street map's names are placed first
        // (they lie above), so without this a plate's name was mostly hidden by a country's.
        "text-allow-overlap": true, "text-ignore-placement": true,
      },
      paint: { "text-color": PLATE_INK.name, "text-halo-color": PLATE_INK.halo, "text-halo-width": 1.4 },
    },
  ] as LayerSpecification[];
}

/**
 * The layer the plates go under: the first of the street map's names (and of
 * the hazards' warnings and the airports), after the weather maps and the
 * night side, so the plates lie over the land, the sea and the borders and
 * under every name. None: on top.
 */
export function platesBefore(layers: readonly { id: string; type: string }[]): string | undefined {
  let from = 0;
  layers.forEach((layer, at) => { if (/^(wxmap$|daynight-)/.test(layer.id)) from = at + 1; });
  for (let at = from; at < layers.length; at++) {
    const layer = layers[at]!;
    if (/^(hazard-areas|infra-)/.test(layer.id) || layer.type === "symbol") return layer.id;
  }
  return undefined;
}
