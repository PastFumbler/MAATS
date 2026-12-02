// The shapes drawn once the map is zoomed in far enough (see layers.ts): a ship's outline and a plane's silhouette,
// both pointing up, painted white into one small picture that deck.gl tints
// with each object's own colour. Each has a fatter twin that is drawn dark
// underneath as a rim.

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

function cell(x: number, width: number) {
  return { x, y: 0, width, height: CELL, mask: true };
}

export const SHAPE_MAPPING = {
  ship: cell(0, SHIP_WIDTH),
  shipRim: cell(SHIP_WIDTH + GAP, SHIP_WIDTH),
  plane: cell(2 * (SHIP_WIDTH + GAP), CELL),
  planeRim: cell(2 * (SHIP_WIDTH + GAP) + CELL + GAP, CELL),
};

/** A shape fills its cell less the inset; this makes its drawn length the size asked for. */
export const SHAPE_SCALE = CELL / (CELL - 2 * INSET);

type Outline = readonly (readonly [number, number])[];

/** Right-hand half of each shape in a 0..1 box, top to bottom; the left half mirrors it. */
const SHIP_HALF: Outline = [[0.5, 0], [0.76, 0.1], [0.96, 0.25], [1, 0.9], [0.86, 1]];
const PLANE_HALF: Outline = [[0.5, 0], [0.545, 0.09], [0.555, 0.36], [1, 0.6], [1, 0.67],
  [0.555, 0.58], [0.54, 0.84], [0.68, 0.94], [0.68, 1], [0.5, 0.96]];

function paint(context: CanvasRenderingContext2D, half: Outline,
  box: { x: number; width: number }, rim: boolean): void {
  const mirrored = half.map(([x, y]) => [1 - x, y] as const).reverse();
  context.beginPath();
  for (const [x, y] of [...half, ...mirrored]) {
    context.lineTo(box.x + INSET + x * (box.width - 2 * INSET), INSET + y * (CELL - 2 * INSET));
  }
  context.closePath();
  context.fill();
  if (rim) context.stroke();
}

/** The picture holding all shapes, as a data URL (nothing is fetched). */
export function drawShapes(): string {
  const canvas = document.createElement("canvas");
  canvas.width = SHAPE_MAPPING.planeRim.x + CELL;
  canvas.height = CELL;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to draw the fleet shapes on");
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineWidth = RIM_WIDTH;
  context.lineJoin = "round";
  paint(context, SHIP_HALF, SHAPE_MAPPING.ship, false);
  paint(context, SHIP_HALF, SHAPE_MAPPING.shipRim, true);
  paint(context, PLANE_HALF, SHAPE_MAPPING.plane, false);
  paint(context, PLANE_HALF, SHAPE_MAPPING.planeRim, true);
  return canvas.toDataURL();
}
