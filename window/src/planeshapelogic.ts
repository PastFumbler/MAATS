// The planes' shapes (docs/ARCHITECTURE.md, "Plane shapes"): which shape a
// plane gets from what the engine sent, the shape's words, how large it is
// drawn, and its outline. Plain rules and plain data, tested without a browser
// (planeshapelogic.test.ts); shapes.ts paints the outlines once into the
// picture the map draws them from. Every outline is Planeteer - MAATS's own.

import { I } from "./protocol";

/** The shapes, in the engine's order (PLANE_SHAPES of engine/protocol.py), then "generic": null, nothing known. */
export const PLANE_SHAPES = ["jet4", "widebody", "jet2", "rearjet", "turboprop2", "turboprop4", "prop1",
  "twinprop", "helicopter", "fighter", "glider", "balloon", "drone", "generic"] as const;
export type PlaneShape = typeof PLANE_SHAPES[number];
/** The index of the generic plane: what a missing, null or unknown value gives. */
export const GENERIC = PLANE_SHAPES.length - 1;

const INDEX = new Map<unknown, number>(PLANE_SHAPES.map((shape, index) => [shape, index]));
// "generic" is the window's own name: the wire sends null for it.
INDEX.delete("generic");

/** The index of the shape an ITEM's position 16 names; the generic plane for anything else (an older engine sends none). */
export function shapeIndex(value: unknown): number {
  return INDEX.get(value) ?? GENERIC;
}

export function shapeAt(index: number): PlaneShape {
  return PLANE_SHAPES[index] ?? "generic";
}

/** The words of each shape, for the hover card and the details panel. */
export const SHAPE_WORDS: Record<PlaneShape, string> = {
  jet4: "Four-engine jet",
  widebody: "Twin-engine wide-body jet",
  jet2: "Twin-engine jet",
  rearjet: "Jet with engines at the tail",
  turboprop2: "Twin turboprop",
  turboprop4: "Four-engine turboprop",
  prop1: "Single-engine propeller plane",
  twinprop: "Light twin propeller plane",
  helicopter: "Helicopter",
  fighter: "Fast military jet",
  glider: "Glider",
  balloon: "Balloon or airship",
  drone: "Drone",
  generic: "Not known",
};

/** The words for what an ITEM's position 16 holds. */
export function shapeWords(value: unknown): string {
  return SHAPE_WORDS[shapeAt(shapeIndex(value))];
}

/**
 * The details panel's rows of a plane with "Shape" (its words) right after
 * "Class", else "Type", else first. Nothing is added for a ship, or when the
 * engine sent no `shape` at all (`undefined`: an engine older than the shapes).
 */
export function withShapeRow(rows: readonly [string, string][], plane: boolean, shape: unknown): [string, string][] {
  if (!plane || shape === undefined) return [...rows];
  const at = (label: string): number => rows.findIndex(([name]) => name === label);
  const after = at("Class") >= 0 ? at("Class") : at("Type");
  return [...rows.slice(0, after + 1), ["Shape", shapeWords(shape)], ...rows.slice(after + 1)];
}

/**
 * The hover card's "Shape" row of an ITEM: none for a ship, and none, as in
 * the details panel, when the item has no position 16 (an engine older than
 * the shapes; the store then gives 16 positions too).
 */
export function hoverShapeRow(plane: boolean, item: readonly unknown[]): [string, string][] {
  return plane && item.length > I.planeShape ? [["Shape", shapeWords(item[I.planeShape])]] : [];
}

// ---------------------------------------------------------------- size

/** Below this zoom every plane is a dot; from it on, its shape (layers.ts uses the same for ships). */
export const SHAPES_FROM_ZOOM = 8.5;
/** Zoomed well in, a plane's shape is never drawn smaller than this many pixels across its cell. */
export const PLANE_MIN_PIXELS = 26;
/** Where shapes begin a plane is drawn at this share of that, and grows to all of it over three zoom levels. */
const PLANE_SHARE_AT_FIRST = 0.75;
const FULL_AFTER_ZOOMS = 3;

/** The smallest size a plane's shape is drawn at this zoom, in pixels (before the window's own scale). */
export function planeMinPixels(zoom: number): number {
  const grown = Math.min(1, Math.max(0, (zoom - SHAPES_FROM_ZOOM) / FULL_AFTER_ZOOMS));
  return PLANE_MIN_PIXELS * (PLANE_SHARE_AT_FIRST + (1 - PLANE_SHARE_AT_FIRST) * grown);
}

/**
 * How much of its cell's width a shape's wings (or rotor, or envelope) take:
 * the wingspan is that share of the size the shape is drawn at.
 */
export const SPAN_SHARE: Record<PlaneShape, number> = {
  jet4: 1, widebody: 1, jet2: 1, rearjet: 1, turboprop2: 1, turboprop4: 1, prop1: 1, twinprop: 1,
  helicopter: 1, fighter: 0.65, glider: 1, balloon: 0.9, drone: 0.89, generic: 1,
};

/** The span a plane whose wingspan is not known is drawn at, in metres (35 m for the generic plane, as before). */
export const TYPICAL_SPAN_M: Record<PlaneShape, number> = {
  jet4: 65, widebody: 60, jet2: 35, rearjet: 22, turboprop2: 27, turboprop4: 40, prop1: 11, twinprop: 12,
  helicopter: 11, fighter: 11, glider: 16, balloon: 18, drone: 15, generic: 35,
};

/** The size a plane's cell is drawn at on the ground, in metres: its wingspan (or its shape's typical one) over its span share. */
export function drawnMetres(span: number | null, shape: number): number {
  const name = shapeAt(shape);
  const metres = span !== null && Number.isFinite(span) && span > 0 ? span : TYPICAL_SPAN_M[name];
  return metres / SPAN_SHARE[name];
}

/**
 * The size a plane is drawn at on the screen, in pixels: its real size at
 * this many metres a pixel, but never less than the smallest size of this
 * zoom. (deck.gl works it out in the shader; this is the same rule, for tests.)
 */
export function drawnPixels(zoom: number, metresPerPixel: number, span: number | null, shape: number): number {
  return Math.max(planeMinPixels(zoom), drawnMetres(span, shape) / metresPerPixel);
}

// ---------------------------------------------------------------- outlines

type Point = readonly [x: number, y: number];

/**
 * One piece of a shape, in a box of 0..1 with the nose at the top (y 0) and
 * the wings across (x 0 to 1). `mirror`: drawn again on the left (x -> 1 - x).
 * A "poly" is the right-hand half of an outline; its mirror closes it.
 * Widths are shares of the box. A "cut" is taken out of what was drawn.
 */
export type Part =
  | { kind: "poly"; half: readonly Point[] }
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number; mirror?: boolean }
  | { kind: "line"; points: readonly Point[]; width: number; mirror?: boolean }
  | { kind: "ring"; cx: number; cy: number; r: number; width: number; mirror?: boolean }
  | { kind: "cut"; points: readonly Point[]; width: number };

const engine = (cx: number, cy: number, rx: number, ry: number): Part => ({ kind: "ellipse", cx, cy, rx, ry, mirror: true });
const propeller = (cx: number, y: number, half: number, width = 0.04): Part =>
  ({ kind: "line", points: [[cx - half, y], [cx + half, y]], width, mirror: cx !== 0.5 });

/** Seams of the balloon: from near its crown out to near its edge. */
function seams(count: number): Part[] {
  return Array.from({ length: count }, (_, n) => {
    const angle = (n / count) * 2 * Math.PI;
    const at = (r: number): Point => [0.5 + r * Math.sin(angle), 0.5 - r * Math.cos(angle)];
    return { kind: "cut", points: [at(0.15), at(0.4)], width: 0.045 } as Part;
  });
}

export const OUTLINES: Record<PlaneShape, readonly Part[]> = {
  // Swept wings, four engines hung ahead of them, a long body.
  jet4: [
    { kind: "poly", half: [[0.5, 0], [0.535, 0.04], [0.545, 0.12], [0.545, 0.36], [1, 0.7], [1, 0.76], [0.545, 0.55],
      [0.54, 0.86], [0.72, 0.955], [0.72, 1], [0.5, 0.97]] },
    // The pods are large and hang well ahead of the wing, so that the two on each side still show as two
    // bumps on its leading edge at the smallest size (review of 5 December 2026).
    engine(0.655, 0.4, 0.05, 0.1), engine(0.84, 0.53, 0.045, 0.09),
  ],
  // Swept wings, two large engines, a broad body.
  widebody: [
    { kind: "poly", half: [[0.5, 0], [0.555, 0.04], [0.575, 0.13], [0.575, 0.38], [1, 0.69], [1, 0.745], [0.575, 0.56],
      [0.56, 0.86], [0.73, 0.95], [0.73, 1], [0.5, 0.975]] },
    engine(0.72, 0.44, 0.065, 0.12),
  ],
  // Swept wings, two small engines, a slim body.
  jet2: [
    { kind: "poly", half: [[0.5, 0], [0.532, 0.05], [0.54, 0.14], [0.54, 0.4], [1, 0.67], [1, 0.72], [0.54, 0.57],
      [0.535, 0.86], [0.7, 0.95], [0.7, 1], [0.5, 0.975]] },
    engine(0.675, 0.465, 0.034, 0.075),
  ],
  // Swept wings with nothing under them, two engines beside the tail, a T-tail at the very end.
  rearjet: [
    { kind: "poly", half: [[0.5, 0], [0.53, 0.05], [0.54, 0.15], [0.54, 0.42], [1, 0.65], [1, 0.7], [0.54, 0.585],
      [0.535, 0.9], [0.75, 0.955], [0.75, 1], [0.5, 0.99]] },
    engine(0.595, 0.75, 0.04, 0.085),
  ],
  // Straight wings, two engines with their propellers ahead.
  turboprop2: [
    { kind: "poly", half: [[0.5, 0.02], [0.53, 0.05], [0.54, 0.12], [0.54, 0.36], [0.985, 0.37], [1, 0.385], [1, 0.44],
      [0.985, 0.455], [0.54, 0.47], [0.533, 0.87], [0.7, 0.9], [0.7, 0.955], [0.52, 0.965], [0.5, 1]] },
    engine(0.67, 0.39, 0.035, 0.115), propeller(0.67, 0.28, 0.115),
  ],
  // Straight wings, four engines with their propellers, a broad body.
  turboprop4: [
    { kind: "poly", half: [[0.5, 0.02], [0.535, 0.05], [0.55, 0.13], [0.55, 0.36], [0.985, 0.37], [1, 0.385], [1, 0.44],
      [0.985, 0.455], [0.55, 0.47], [0.545, 0.86], [0.72, 0.89], [0.72, 0.95], [0.53, 0.965], [0.5, 1]] },
    engine(0.64, 0.39, 0.032, 0.105), engine(0.82, 0.39, 0.03, 0.1),
    propeller(0.64, 0.29, 0.085), propeller(0.82, 0.295, 0.085),
  ],
  // A short body, straight wings, a propeller at the nose.
  prop1: [
    { kind: "poly", half: [[0.5, 0.12], [0.545, 0.15], [0.55, 0.32], [0.985, 0.32], [1, 0.335], [1, 0.43], [0.985, 0.445],
      [0.55, 0.445], [0.525, 0.78], [0.69, 0.8], [0.69, 0.865], [0.52, 0.87], [0.5, 0.89]] },
    propeller(0.5, 0.1, 0.15, 0.055),
  ],
  // A short body with a pointed nose, straight wings, two small engines with propellers.
  twinprop: [
    { kind: "poly", half: [[0.5, 0.1], [0.53, 0.15], [0.545, 0.3], [0.545, 0.36], [0.985, 0.37], [1, 0.385], [1, 0.45],
      [0.985, 0.465], [0.545, 0.47], [0.525, 0.8], [0.68, 0.82], [0.68, 0.875], [0.52, 0.885], [0.5, 0.9]] },
    engine(0.69, 0.37, 0.05, 0.12), propeller(0.69, 0.245, 0.12, 0.05),
  ],
  // A body, a tail boom with its small rotor, and two crossed rotor blades as wide as the rotor.
  helicopter: [
    { kind: "ellipse", cx: 0.5, cy: 0.42, rx: 0.12, ry: 0.18 },
    { kind: "line", points: [[0.5, 0.55], [0.5, 0.94]], width: 0.065 },
    { kind: "line", points: [[0.42, 0.93], [0.58, 0.93]], width: 0.05 },
    { kind: "line", points: [[0.15, 0.07], [0.85, 0.77]], width: 0.06 },
    { kind: "line", points: [[0.85, 0.07], [0.15, 0.77]], width: 0.06 },
  ],
  // A long pointed body, short swept wings, small tailplanes.
  fighter: [
    { kind: "poly", half: [[0.5, 0], [0.52, 0.08], [0.545, 0.25], [0.55, 0.42], [0.825, 0.66], [0.825, 0.72],
      [0.555, 0.72], [0.555, 0.8], [0.665, 0.92], [0.665, 0.97], [0.54, 0.97], [0.53, 1], [0.5, 1]] },
  ],
  // Very long, thin, straight wings, a slim short body, a T-tail.
  glider: [
    { kind: "poly", half: [[0.5, 0.2], [0.53, 0.24], [0.535, 0.345], [0.98, 0.365], [1, 0.38], [1, 0.405],
      [0.98, 0.42], [0.535, 0.435], [0.52, 0.66], [0.63, 0.665], [0.63, 0.715], [0.515, 0.72], [0.5, 0.73]] },
  ],
  // A round envelope with its seams, seen from above.
  balloon: [
    { kind: "ellipse", cx: 0.5, cy: 0.5, rx: 0.45, ry: 0.45 },
    { kind: "cut", points: [[0.5, 0.5], [0.5, 0.5]], width: 0.12 },
    ...seams(6),
  ],
  // Four arms, a rotor ring at the end of each, a body pointing forward.
  drone: [
    { kind: "line", points: [[0.24, 0.24], [0.76, 0.76]], width: 0.06 },
    { kind: "line", points: [[0.76, 0.24], [0.24, 0.76]], width: 0.06 },
    { kind: "ring", cx: 0.75, cy: 0.25, r: 0.17, width: 0.05, mirror: true },
    { kind: "ring", cx: 0.75, cy: 0.75, r: 0.17, width: 0.05, mirror: true },
    { kind: "poly", half: [[0.5, 0.32], [0.56, 0.4], [0.58, 0.6], [0.5, 0.66]] },
  ],
  // The silhouette every plane was drawn as before 5 December 2026.
  generic: [
    { kind: "poly", half: [[0.5, 0], [0.545, 0.09], [0.555, 0.36], [1, 0.6], [1, 0.67], [0.555, 0.58], [0.54, 0.84],
      [0.68, 0.94], [0.68, 1], [0.5, 0.96]] },
  ],
};

/** The points a part reaches (its mirror included; a ring with its width, a line without), for tests. */
export function partPoints(part: Part): Point[] {
  const mirrored = (points: readonly Point[], mirror: boolean | undefined): Point[] =>
    mirror ? [...points, ...points.map(([x, y]) => [1 - x, y] as Point)] : [...points];
  switch (part.kind) {
    case "poly": return mirrored(part.half, true);
    case "ellipse": return mirrored([[part.cx - part.rx, part.cy - part.ry], [part.cx + part.rx, part.cy + part.ry]], part.mirror);
    case "ring": {
      const reach = part.r + part.width / 2;
      return mirrored([[part.cx - reach, part.cy - reach], [part.cx + reach, part.cy + reach]], part.mirror);
    }
    case "line": return mirrored(part.points, part.mirror);
    case "cut": return [...part.points];
  }
}
