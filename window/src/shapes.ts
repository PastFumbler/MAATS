// The shapes drawn once the map is zoomed in far enough (see layers.ts): a ship's outline and every plane
// shape (planeshapelogic.ts, docs/ARCHITECTURE.md "Plane shapes"), all pointing up, painted white into
// one picture that deck.gl tints with each object's own colour. Each has a fatter twin that is drawn
// dark underneath as a rim. Painted once, at start, from our own outlines: nothing is fetched.

import { OUTLINES, PLANE_SHAPES } from "./planeshapelogic";
import type { Part } from "./planeshapelogic";

const CELL = 128;
/** Empty border inside each cell, so that the rim is not cut off at the cell's edge. */
const INSET = 8;
const RIM_WIDTH = 12;
/**
 * Empty space between neighbouring cells. A shape drawn small is sampled from
 * reduced copies of the picture, where one sample spans several pixels: with
 * the cells touching, each shape picked up a hairline of its neighbour.
 */
const GAP = 32;
const SHIP_WIDTH = 48;
/**
 * The planes' cells are larger, for the finer shapes and for a plane drawn
 * large when zoomed far in; inset and rim grow with them, so that a plane's
 * cell is drawn exactly as a ship's is (the same SHAPE_SCALE). 384 px (192
 * until the review of 5 December 2026): an A380 at its real wingspan fills
 * about 540 px at zoom 18 in Finland, and from 192 px it was a stretched,
 * soft-edged picture from zoom 17 on; from 384 it is stretched at most 1.4
 * times there. The gap grows with the cells, as a small plane is sampled
 * from a copy reduced as many times more.
 */
const PLANE_CELL = 384;
const PLANE_INSET = (INSET * PLANE_CELL) / CELL;
const PLANE_RIM_WIDTH = (RIM_WIDTH * PLANE_CELL) / CELL;
const PLANE_GAP = (GAP * PLANE_CELL) / 192;
/** The planes' cells stand in rows of this many, under the ship's: first every shape, then every rim. */
const PER_ROW = 7;
const PLANE_TOP = CELL + PLANE_GAP;
const ROWS = 2 * Math.ceil(PLANE_SHAPES.length / PER_ROW);

export interface Cell { x: number; y: number; width: number; height: number; mask: true }

function cell(x: number, y: number, width: number, height: number): Cell {
  return { x, y, width, height, mask: true };
}

/** The cell of plane shape `index`, or of its rim. */
export function planeCell(index: number, rim: boolean): Cell {
  const row = Math.floor(index / PER_ROW) + (rim ? ROWS / 2 : 0);
  return cell((index % PER_ROW) * (PLANE_CELL + PLANE_GAP), PLANE_TOP + row * (PLANE_CELL + PLANE_GAP), PLANE_CELL,
    PLANE_CELL);
}

const GENERIC = PLANE_SHAPES.indexOf("generic");

export const SHAPE_MAPPING: Record<string, Cell> = {
  ship: cell(0, 0, SHIP_WIDTH, CELL),
  shipRim: cell(SHIP_WIDTH + GAP, 0, SHIP_WIDTH, CELL),
  // The generic plane, by the names it always had.
  plane: planeCell(GENERIC, false),
  planeRim: planeCell(GENERIC, true),
  ...Object.fromEntries(PLANE_SHAPES.flatMap((shape, index) =>
    [[`plane-${shape}`, planeCell(index, false)], [`plane-${shape}-rim`, planeCell(index, true)]])),
};

/** A shape fills its cell less the inset; this makes its drawn length the size asked for. */
export const SHAPE_SCALE = CELL / (CELL - 2 * INSET);

const PICTURE_WIDTH = PER_ROW * (PLANE_CELL + PLANE_GAP) - PLANE_GAP;
const PICTURE_HEIGHT = PLANE_TOP + ROWS * (PLANE_CELL + PLANE_GAP) - PLANE_GAP;

/**
 * What deck.gl's IconLayer keeps for each icon (offset x, offset y, x, y,
 * width, height, mask), for every plane shape and for its rim: copied into
 * the planes' own column, seven numbers per plane (layers.ts).
 */
export const ICON_DEF_SIZE = 7;
function iconDefs(rim: boolean): Float32Array {
  const defs = new Float32Array(PLANE_SHAPES.length * ICON_DEF_SIZE);
  PLANE_SHAPES.forEach((_, index) => {
    const { x, y, width, height } = planeCell(index, rim);
    defs.set([0, 0, x, y, width, height, 1], index * ICON_DEF_SIZE);
  });
  return defs;
}
export const PLANE_ICON_DEFS = iconDefs(false);
export const PLANE_RIM_ICON_DEFS = iconDefs(true);

type Outline = readonly (readonly [number, number])[];

/** Right-hand half of the ship in a 0..1 box, top to bottom; the left half mirrors it. */
const SHIP_HALF: Outline = [[0.5, 0], [0.76, 0.1], [0.96, 0.25], [1, 0.9], [0.86, 1]];

function paintShip(context: CanvasRenderingContext2D, box: Cell, rim: boolean): void {
  const mirrored = SHIP_HALF.map(([x, y]) => [1 - x, y] as const).reverse();
  context.beginPath();
  for (const [x, y] of [...SHIP_HALF, ...mirrored]) {
    context.lineTo(box.x + INSET + x * (box.width - 2 * INSET), box.y + INSET + y * (CELL - 2 * INSET));
  }
  context.closePath();
  context.fill();
  if (rim) context.stroke();
}

/** One plane shape into its cell: filled white, or (`rim`) fattened by the rim's width all round. */
function paintPlane(context: CanvasRenderingContext2D, parts: readonly Part[], box: Cell, rim: boolean): void {
  const inner = PLANE_CELL - 2 * PLANE_INSET;
  const X = (x: number): number => box.x + PLANE_INSET + x * inner;
  const Y = (y: number): number => box.y + PLANE_INSET + y * inner;
  const extra = rim ? PLANE_RIM_WIDTH : 0;
  const sides = (mirror: boolean | undefined): ((x: number) => number)[] =>
    mirror ? [(x) => x, (x) => 1 - x] : [(x) => x];
  context.lineJoin = "round";
  context.lineCap = "round";
  for (const part of parts) {
    if (part.kind === "cut") {
      if (rim) continue;            // the rim is solid: a cut only shows on the shape itself
      context.save();
      context.globalCompositeOperation = "destination-out";
      context.lineWidth = part.width * inner;
      context.beginPath();
      const [first, ...rest] = part.points;
      context.moveTo(X(first![0]), Y(first![1]));
      for (const [x, y] of rest.length ? rest : [first!]) context.lineTo(X(x), Y(y));
      context.stroke();
      context.restore();
      continue;
    }
    if (part.kind === "poly") {
      const mirrored = part.half.map(([x, y]) => [1 - x, y] as const).reverse();
      context.beginPath();
      for (const [x, y] of [...part.half, ...mirrored]) context.lineTo(X(x), Y(y));
      context.closePath();
      context.fill();
      if (rim) {
        context.lineWidth = extra;
        context.stroke();
      }
      continue;
    }
    for (const side of sides(part.mirror)) {
      context.beginPath();
      if (part.kind === "ellipse") {
        context.ellipse(X(side(part.cx)), Y(part.cy), part.rx * inner, part.ry * inner, 0, 0, 2 * Math.PI);
        context.fill();
        if (rim) {
          context.lineWidth = extra;
          context.stroke();
        }
      } else if (part.kind === "ring") {
        context.arc(X(side(part.cx)), Y(part.cy), part.r * inner, 0, 2 * Math.PI);
        context.lineWidth = part.width * inner + extra;
        context.stroke();
      } else {
        const [first, ...rest] = part.points;
        context.moveTo(X(side(first![0])), Y(first![1]));
        for (const [x, y] of rest) context.lineTo(X(side(x)), Y(y));
        context.lineWidth = part.width * inner + extra;
        context.stroke();
      }
    }
  }
}

/** The picture holding all shapes, as a data URL (nothing is fetched). */
export function drawShapes(): string {
  const canvas = document.createElement("canvas");
  canvas.width = PICTURE_WIDTH;
  canvas.height = PICTURE_HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the fleet shapes on");
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineWidth = RIM_WIDTH;
  context.lineJoin = "round";
  paintShip(context, SHAPE_MAPPING.ship!, false);
  paintShip(context, SHAPE_MAPPING.shipRim!, true);
  PLANE_SHAPES.forEach((shape, index) => {
    paintPlane(context, OUTLINES[shape], planeCell(index, false), false);
    paintPlane(context, OUTLINES[shape], planeCell(index, true), true);
  });
  return canvas.toDataURL();
}
