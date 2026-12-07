// The natural hazards' symbols for the map and the page (docs/ARCHITECTURE.md,
// "Natural hazards"): the diamond plate in the colour of the severity, and on
// it, in the dark ink, the glyph of the kind (hazardlogic.ts, HAZARD_GLYPHS:
// the news symbols' own earthquake, storm, flood, wildfire and volcano, and a
// tornado and an iceberg drawn for the hazards).
//
// For the map they are painted ONCE into their own atlas (64 by 64 pixels a
// picture), apart from the news symbols' atlas, which keeps its own layout.

import { HAZARD_GLYPHS, HAZARD_ICONS, PLATE } from "./hazardlogic";
import type { HazardIcon } from "./hazardlogic";
import { ATLAS_CELL, drawParts, paint } from "./newsglyphs";
import type { HazardKind } from "./protocol";

const COLUMNS = 4;

/** Where each picture stands in the atlas, as deck.gl's IconLayer wants it (`mask`: drawn in the colour asked for). */
export const HAZARD_ATLAS_MAPPING: Record<HazardIcon, { x: number; y: number; width: number; height: number; mask: true }> =
  Object.fromEntries(HAZARD_ICONS.map((icon, index) => [icon, {
    x: (index % COLUMNS) * ATLAS_CELL, y: Math.floor(index / COLUMNS) * ATLAS_CELL,
    width: ATLAS_CELL, height: ATLAS_CELL, mask: true as const,
  }])) as Record<HazardIcon, { x: number; y: number; width: number; height: number; mask: true }>;

let atlas: string | null = null;
let draws = 0;

/** The atlas, painted the first time it is asked for and kept: every picture white on nothing, which deck.gl tints. */
export function hazardAtlas(): string {
  if (atlas !== null) return atlas;
  const canvas = document.createElement("canvas");
  canvas.width = COLUMNS * ATLAS_CELL;
  canvas.height = Math.ceil(HAZARD_ICONS.length / COLUMNS) * ATLAS_CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to paint the hazard symbols on");
  for (const icon of HAZARD_ICONS) {
    const at = HAZARD_ATLAS_MAPPING[icon];
    context.save();
    context.translate(at.x, at.y);
    context.scale(ATLAS_CELL / 24, ATLAS_CELL / 24);
    paint(context, icon === "plate" ? PLATE : HAZARD_GLYPHS[icon]);
    context.restore();
  }
  atlas = canvas.toDataURL();
  draws++;
  return atlas;
}

/** How often the atlas has been painted in this page (for tests: once). */
export function hazardAtlasDraws(): number {
  return draws;
}

const SVG = "http://www.w3.org/2000/svg";
/** The glyph's share of the plate, and so its place in the middle. */
const GLYPH_SCALE = 0.5;

/**
 * A hazard's sign for the page, as on the map: the diamond in the colour of
 * the element (its severity's, set by styles.css through data-severity), the
 * glyph on it in the dark ink. Class "icon hazard-sign", data-kind.
 */
export function hazardSignSvg(kind: HazardKind): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "icon hazard-sign");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.kind = kind;
  const plate = document.createElementNS(SVG, "g");
  plate.setAttribute("class", "hazard-sign-plate");
  drawParts(plate, PLATE);
  const glyph = document.createElementNS(SVG, "g");
  glyph.setAttribute("class", "hazard-sign-glyph");
  const shift = 12 - 12 * GLYPH_SCALE;
  glyph.setAttribute("transform", `translate(${shift} ${shift}) scale(${GLYPH_SCALE})`);
  drawParts(glyph, HAZARD_GLYPHS[kind]);
  svg.append(plate, glyph);
  return svg;
}
