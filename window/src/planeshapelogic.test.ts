// Tests of the planes' shapes (docs/ARCHITECTURE.md, "Plane shapes"): which
// shape a value gives, the words, the drawn size by zoom and by wingspan, and
// the outlines. Run with "npm test".

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import {
  drawnMetres, drawnPixels, GENERIC, hoverShapeRow, OUTLINES, partPoints, PLANE_MIN_PIXELS, PLANE_SHAPES,
  planeMinPixels, shapeAt, shapeIndex, shapeWords, SHAPE_WORDS, SHAPES_FROM_ZOOM, SPAN_SHARE, TYPICAL_SPAN_M,
  withShapeRow,
} from "./planeshapelogic";
import { ICON_DEF_SIZE, planeCell, PLANE_ICON_DEFS, PLANE_RIM_ICON_DEFS } from "./shapes";

/** The engine's PLANE_SHAPES (engine/protocol.py), in its order. */
const ENGINE_SHAPES = ["jet4", "widebody", "jet2", "rearjet", "turboprop2", "turboprop4", "prop1", "twinprop",
  "helicopter", "fighter", "glider", "balloon", "drone"];

test("the shapes are the engine's thirteen in its order, then the generic plane", () => {
  assert.deepEqual(PLANE_SHAPES.slice(0, -1), ENGINE_SHAPES);
  assert.equal(PLANE_SHAPES[GENERIC], "generic");
  ENGINE_SHAPES.forEach((shape, index) => {
    assert.equal(shapeIndex(shape), index);
    assert.equal(shapeAt(index), shape);
  });
});

test("null, a missing value, a value not known and the window's own word all give the generic plane", () => {
  for (const value of [null, undefined, "", "generic", "spaceship", "JET4", 3, {}, ["jet4"]]) {
    assert.equal(shapeIndex(value), GENERIC, String(value));
  }
  assert.equal(shapeAt(99), "generic");
  assert.equal(shapeAt(-1), "generic");
});

test("every shape has plain words; the generic plane's are 'Not known'", () => {
  assert.equal(shapeWords("jet4"), "Four-engine jet");
  assert.equal(shapeWords("widebody"), "Twin-engine wide-body jet");
  assert.equal(shapeWords("jet2"), "Twin-engine jet");
  assert.equal(shapeWords("rearjet"), "Jet with engines at the tail");
  assert.equal(shapeWords("turboprop2"), "Twin turboprop");
  assert.equal(shapeWords("turboprop4"), "Four-engine turboprop");
  assert.equal(shapeWords("prop1"), "Single-engine propeller plane");
  assert.equal(shapeWords("twinprop"), "Light twin propeller plane");
  assert.equal(shapeWords("helicopter"), "Helicopter");
  assert.equal(shapeWords("fighter"), "Fast military jet");
  assert.equal(shapeWords("glider"), "Glider");
  assert.equal(shapeWords("balloon"), "Balloon or airship");
  assert.equal(shapeWords("drone"), "Drone");
  assert.equal(shapeWords(null), "Not known");
  assert.equal(shapeWords(undefined), "Not known");
  // No two shapes share words, and none is longer than the hover card has room for.
  const words = Object.values(SHAPE_WORDS);
  assert.equal(new Set(words).size, PLANE_SHAPES.length);
  assert.ok(words.every((text) => text.length > 0 && text.length <= 30));
});

test("the details panel gets 'Shape' after Class (or Type, or first); nothing for a ship or an older engine", () => {
  const rows: [string, string][] = [["Callsign", "QXSHA"], ["Type", "Airbus A380-800 (A388)"], ["Class", "Airliner"],
    ["Operator", "Flight line (made-up)"]];
  assert.deepEqual(withShapeRow(rows, true, "jet4").map(([label]) => label),
    ["Callsign", "Type", "Class", "Shape", "Operator"]);
  assert.deepEqual(withShapeRow(rows, true, "jet4")[3], ["Shape", "Four-engine jet"]);
  const noClass = rows.filter(([label]) => label !== "Class");
  assert.deepEqual(withShapeRow(noClass, true, null).map(([label]) => label), ["Callsign", "Type", "Shape", "Operator"]);
  assert.deepEqual(withShapeRow(noClass, true, null)[2], ["Shape", "Not known"]);
  assert.deepEqual(withShapeRow([["Callsign", "X"]], true, "drone"), [["Shape", "Drone"], ["Callsign", "X"]]);
  assert.deepEqual(withShapeRow(rows, false, "jet4"), rows);           // a ship
  assert.deepEqual(withShapeRow(rows, true, undefined), rows);         // an engine that sent no shape
});

test("deck.gl's IconLayer still keeps each icon as the seven numbers layers.ts hands it (instanceIconDefs)", () => {
  // layers.ts gives each plane its cell through IconLayer's own column "instanceIconDefs", which is not
  // public API. Should a deck.gl upgrade rename or reorder it, every plane would quietly be the generic
  // plane: this says so at once instead of only in the window suite (planeicons.test.mjs c).
  // ("npm test" runs from window/, where node_modules is.)
  const source = readFileSync(join(process.cwd(), "node_modules", "@deck.gl", "layers", "dist", "icon-layer",
    "icon-layer.js"), "utf8");
  assert.match(source, /instanceIconDefs:\s*\{\s*size:\s*7,/, "instanceIconDefs is no longer a column of 7");
  assert.match(source, /instanceOffsets:\s*\{\s*size:\s*2,\s*elementOffset:\s*0\s*\}/);
  assert.match(source, /instanceIconFrames:\s*\{\s*size:\s*4,\s*elementOffset:\s*2\s*\}/);
  assert.match(source, /return \[width \/ 2 - anchorX, height \/ 2 - anchorY, x, y, width, height, mask \? 1 : 0\];/,
    "getInstanceIconDef no longer gives offset x, offset y, x, y, width, height, mask");
  // ... and shapes.ts writes them in that order: no offset (centred), the cell, masked.
  assert.equal(ICON_DEF_SIZE, 7);
  PLANE_SHAPES.forEach((_, index) => {
    for (const [defs, rim] of [[PLANE_ICON_DEFS, false], [PLANE_RIM_ICON_DEFS, true]] as const) {
      const { x, y, width, height } = planeCell(index, rim);
      assert.deepEqual([...defs.subarray(index * 7, index * 7 + 7)], [0, 0, x, y, width, height, 1]);
    }
  });
});

test("the hover card's 'Shape' row agrees with the details panel: none for a ship or an older engine", () => {
  const head = ["p:1", 1, 60, 25, 0, null, 0, 45, 1, "QXSHA", 64.4, 0, null, "A388", null, "airliner"];
  assert.deepEqual(hoverShapeRow(true, [...head, "jet4"]), [["Shape", "Four-engine jet"]]);
  assert.deepEqual(hoverShapeRow(true, [...head, null]), [["Shape", "Not known"]]);
  assert.deepEqual(hoverShapeRow(true, head), []);                     // 16 positions: an engine older than the shapes
  assert.deepEqual(hoverShapeRow(false, [...head, "jet4"]), []);       // a ship
});

test("a plane is drawn at least 20 px across where shapes begin, growing to 26 px three zoom levels in", () => {
  assert.equal(SHAPES_FROM_ZOOM, 8.5);
  assert.equal(planeMinPixels(SHAPES_FROM_ZOOM), 19.5);
  assert.equal(planeMinPixels(SHAPES_FROM_ZOOM + 1.5), 22.75);
  assert.equal(planeMinPixels(SHAPES_FROM_ZOOM + 3), PLANE_MIN_PIXELS);
  assert.equal(planeMinPixels(18), PLANE_MIN_PIXELS);
  assert.equal(planeMinPixels(4), 19.5);
});

test("zoomed far in, a plane is drawn at its real wingspan; never smaller than the smallest size", () => {
  const jumbo = shapeIndex("jet4"), cessna = shapeIndex("prop1"), fighter = shapeIndex("fighter");
  assert.equal(drawnMetres(64.4, jumbo), 64.4);
  // The fighter's wings take 0.65 of its cell: its cell is drawn as much larger.
  assert.ok(Math.abs(drawnMetres(9.9, fighter) - 9.9 / 0.65) < 1e-9);
  // No wingspan, or a broken one: the shape's typical span (35 m for the generic plane, as before).
  assert.equal(drawnMetres(null, GENERIC), 35);
  assert.equal(drawnMetres(null, cessna), TYPICAL_SPAN_M.prop1);
  assert.equal(drawnMetres(Number.NaN, jumbo), TYPICAL_SPAN_M.jet4);
  assert.equal(drawnMetres(-3, jumbo), TYPICAL_SPAN_M.jet4);
  assert.equal(drawnMetres(null, shapeIndex("balloon")), TYPICAL_SPAN_M.balloon / SPAN_SHARE.balloon);
  // Zoom 14.5 at 60 degrees north (about 3.3 m a pixel): a 747 is 19.5 px of wing, less than 26: 26 px.
  assert.equal(drawnPixels(14.5, 3.3, 64.4, jumbo), 26);
  // Zoom 17 there (0.6 m a pixel): its real size, 107 px; a Cessna 18 px: 26 px still.
  assert.ok(Math.abs(drawnPixels(17, 0.6, 64.4, jumbo) - 64.4 / 0.6) < 1e-9);
  assert.equal(drawnPixels(17, 0.6, 11, cessna), 26 > 11 / 0.6 ? 26 : 11 / 0.6);
  // Bigger planes are never drawn smaller than smaller ones.
  for (const mpp of [10, 3, 1, 0.3]) {
    assert.ok(drawnPixels(16, mpp, 79.8, jumbo) >= drawnPixels(16, mpp, 35.8, shapeIndex("jet2")));
  }
});

test("every shape has an outline that stays inside its box, and the span share fits it", () => {
  for (const shape of PLANE_SHAPES) {
    const parts = OUTLINES[shape];
    assert.ok(parts.length > 0, shape);
    const points = parts.flatMap(partPoints);
    for (const [x, y] of points) assert.ok(x >= 0 && x <= 1 && y >= 0 && y <= 1, `${shape}: ${x}, ${y}`);
    // The widest point of the drawn parts (cuts aside) is the span share of the box; for the
    // helicopter, whose rotor turns, the length of its crossed blades (each as long as the rotor is wide).
    const drawn = parts.filter((part) => part.kind !== "cut").flatMap(partPoints);
    const blades = parts.filter((part) => part.kind === "line" && part.points.length === 2
      && part.points[0]![0] !== part.points[1]![0] && part.points[0]![1] !== part.points[1]![1]);
    const width = shape === "helicopter"
      ? Math.max(...blades.map((part) => part.kind === "line"
        ? Math.hypot(part.points[1]![0] - part.points[0]![0], part.points[1]![1] - part.points[0]![1]) : 0))
      : Math.max(...drawn.map(([x]) => x)) - Math.min(...drawn.map(([x]) => x));
    assert.ok(Math.abs(width - SPAN_SHARE[shape]) < 0.03, `${shape}: ${width} wide, said ${SPAN_SHARE[shape]}`);
    // Symmetric about the middle, so that a heading turns it about its own axis.
    const left = Math.min(...drawn.map(([x]) => x)), right = Math.max(...drawn.map(([x]) => x));
    assert.ok(Math.abs(left + right - 1) < 1e-9, `${shape} is not centred`);
  }
});

test("no two outlines are the same", () => {
  const keys = PLANE_SHAPES.map((shape) => JSON.stringify(OUTLINES[shape]));
  assert.equal(new Set(keys).size, PLANE_SHAPES.length);
});
