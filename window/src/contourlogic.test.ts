// Tests of the contour lines worked out in the page (docs/ARCHITECTURE.md,
// "Terrain"): the terrarium heights, the interval by zoom, marching squares on
// made-up hills, and the vector tile, read back with the very reader MapLibre
// uses (@mapbox/vector-tile). Run with "npm test". Every height is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { VectorTile } from "@mapbox/vector-tile";
import { PbfReader as Pbf } from "pbf";

import {
  assembleGrid, CONTOUR_LAYER, ContourMaker, contourStep, contourTile, contourUrl, encodeContours, EXTENT, GRID,
  isolines, KEEP_TILES, readContourUrl, sampleTile, seaContourStep, terrarium, TileQueue,
} from "./contourlogic";

const SIZE = GRID + 1;

/** A grid of heights from a function of the grid's own x and y. */
function gridOf(height: (x: number, y: number) => number, size = SIZE): Float32Array {
  const grid = new Float32Array(size * size);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) grid[y * size + x] = height(x, y);
  return grid;
}

/** A made-up cone: 1,000 m at the middle, 10 m lower per grid step, the sea beyond. */
const cone = (x: number, y: number): number => Math.max(0, 1000 - 10 * Math.hypot(x - 128, y - 128));

/** RGBA terrarium pixels of a made-up tile `width` pixels wide. */
function terrariumPixels(width: number, height: (x: number, y: number) => number): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * width * 4);
  for (let y = 0; y < width; y++) {
    for (let x = 0; x < width; x++) {
      const value = height(x, y) + 32768;
      const at = (y * width + x) * 4;
      rgba[at] = Math.floor(value / 256);
      rgba[at + 1] = Math.floor(value) % 256;
      rgba[at + 2] = Math.floor((value - Math.floor(value)) * 256);
      rgba[at + 3] = 255;
    }
  }
  return rgba;
}

test("terrarium pixels are metres: R * 256 + G + B / 256 - 32768", () => {
  assert.equal(terrarium(128, 0, 0), 0);
  assert.equal(terrarium(128, 100, 128), 100.5);
  assert.equal(terrarium(143, 216, 0), 4056);
  assert.equal(terrarium(127, 206, 0), -50);
});

test("the interval: 500 m to zoom 6, 200 m at 7 and 8, 100 m from 9 and in the pack's deepest tiles", () => {
  assert.deepEqual([5, 6, 7, 8, 9, 10].map((z) => contourStep(z, 12)), [500, 500, 200, 200, 100, 100]);
  assert.deepEqual([5, 6, 7, 8].map((z) => contourStep(z, 8)), [500, 500, 200, 100]);
  assert.deepEqual([5, 6, 7].map((z) => contourStep(z, 7)), [500, 500, 100]);
});

test("the contour address names the pack and the tile, and nothing else is accepted", () => {
  const url = contourUrl({ file: "terrain-z8.pmtiles", bytes: 3_200_000_000 });
  assert.equal(url, "contour://terrain-z8.pmtiles@3200000000/{z}/{x}/{y}");
  assert.deepEqual(readContourUrl("contour://terrain-z8.pmtiles@3200000000/7/66/45"),
    { file: "terrain-z8.pmtiles", bytes: 3_200_000_000, z: 7, x: 66, y: 45, sea: false });
  // A seabed pack's depth contours say so in the address.
  const sea = contourUrl({ file: "seabed-z7.pmtiles", bytes: 1_600_000_000 }, true);
  assert.equal(sea, "contour://seabed-z7.pmtiles@1600000000/sea/{z}/{x}/{y}");
  assert.deepEqual(readContourUrl("contour://seabed-z7.pmtiles@1600000000/sea/5/3/9"),
    { file: "seabed-z7.pmtiles", bytes: 1_600_000_000, z: 5, x: 3, y: 9, sea: true });
  assert.equal(readContourUrl("contour://seabed-z7.pmtiles@1/land/5/3/9"), null);
  for (const bad of ["contour://terrain-z8.pmtiles@1/3/8/0", "contour://../keys.json@1/1/0/0",
    "contour://http://example.com/x.pmtiles@1/1/0/0", "contour://terrain%2F..%2Fx.pmtiles@1/1/0/0",
    "pmtiles://terrain-z8.pmtiles@1/1/0/0", "contour://terrain-z8.json@1/1/0/0"]) {
    assert.equal(readContourUrl(bad), null, bad);
  }
});

test("depth contours: every 1,000 m to zoom 4, every 200 m from 5; below 0 m only, the coast left out", () => {
  assert.deepEqual([2, 4, 5, 7].map(seaContourStep), [1000, 1000, 200, 200]);
  // A made-up pit: 900 m deep at the middle, 10 m shallower per grid step, land (0 m and above) beyond.
  const pit = (x: number, y: number): number => Math.min(50, -900 + 10 * Math.hypot(x - 128, y - 128));
  const lines = isolines(gridOf(pit), SIZE, 200, true);
  assert.deepEqual([...lines.keys()].sort((a, b) => a - b), [-800, -600, -400, -200]);
  for (const [level, rings] of lines) assert.equal(rings.length, 1, `${level} m: ${rings.length} lines`);
  // The same grid as land contours: nothing below 0 m is drawn there.
  assert.equal(isolines(gridOf(pit), SIZE, 200).size, 0);
});

test("a cone gives one closed ring per height, where the height really is", () => {
  const lines = isolines(gridOf(cone), SIZE, 100);
  assert.deepEqual([...lines.keys()], [100, 200, 300, 400, 500, 600, 700, 800, 900]);
  for (const [level, rings] of lines) {
    assert.equal(rings.length, 1, `${level} m: ${rings.length} lines`);
    const ring = rings[0]!;
    assert.equal(ring[0], ring.at(-2));
    assert.equal(ring[1], ring.at(-1), "closed");
    const radius = (1000 - level) / 10;
    for (let at = 0; at < ring.length; at += 2) {
      const distance = Math.hypot(ring[at]! - 128, ring[at + 1]! - 128);
      assert.ok(Math.abs(distance - radius) < 0.6, `${level} m: a point ${distance} from the top, not ${radius}`);
    }
  }
  // No line at sea level: the coast is the street map's.
  assert.ok(!lines.has(0));
});

test("a slope gives open lines from edge to edge; two hills and a saddle stay apart", () => {
  const slope = isolines(gridOf((x) => x * 4), SIZE, 100);
  for (const [level, found] of slope) {
    assert.equal(found.length, 1, `${level} m`);
    const line = found[0]!;
    const ys = line.filter((_, at) => at % 2 === 1);
    assert.deepEqual([Math.min(...ys), Math.max(...ys)], [0, GRID], "from the top edge to the bottom edge");
    assert.ok(line.every((value, at) => at % 2 === 1 || Math.abs(value - level / 4) < 1e-6));
  }
  const twoHills = (x: number, y: number): number =>
    Math.max(0, 900 - 12 * Math.hypot(x - 90, y - 128), 900 - 12 * Math.hypot(x - 166, y - 128));
  const lines = isolines(gridOf(twoHills), SIZE, 100);
  // High up, each hill has its own ring; low down, one ring goes round both.
  assert.equal(lines.get(800)!.length, 2);
  assert.equal(lines.get(100)!.length, 1);
  for (const rings of lines.values()) {
    for (const ring of rings) assert.ok(ring[0] === ring.at(-2) && ring[1] === ring.at(-1), "every ring closes");
  }
});

test("the vector tile reads back with MapLibre's own reader: one layer, lines in the tile, each with its height", () => {
  const lines = isolines(gridOf(cone), SIZE, 100);
  const bytes = encodeContours(lines, GRID);
  const tile = new VectorTile(new Pbf(bytes));
  const layer = tile.layers[CONTOUR_LAYER]!;
  assert.ok(layer);
  assert.equal(layer.extent, EXTENT);
  assert.equal(layer.length, 9);
  const heights: number[] = [];
  for (let at = 0; at < layer.length; at++) {
    const feature = layer.feature(at);
    assert.equal(feature.type, 2, "a line");
    heights.push(feature.properties.ele as number);
    const [ring] = feature.loadGeometry();
    assert.ok(ring!.length > 20);
    for (const point of ring!) assert.ok(point.x >= 0 && point.x <= EXTENT && point.y >= 0 && point.y <= EXTENT);
    // The 500 m ring: 50 grid steps from the top, 16 tile units a step.
    if (feature.properties.ele === 500) {
      const middle = EXTENT / 2;
      assert.ok(ring!.every((point) => Math.abs(Math.hypot(point.x - middle, point.y - middle) - 800) < 12));
    }
  }
  assert.deepEqual(heights, [100, 200, 300, 400, 500, 600, 700, 800, 900]);
  // Flat land, or the sea: an empty tile.
  assert.equal(encodeContours(isolines(gridOf(() => 50), SIZE, 100), GRID).length, 0);
  // The whole work of a tile: the interval of its zoom.
  const z6 = new VectorTile(new Pbf(contourTile(gridOf(cone), 6, 8))).layers[CONTOUR_LAYER]!;
  assert.deepEqual(Array.from({ length: z6.length }, (_, at) => z6.feature(at).properties.ele), [500]);
});

test("a tile's grid takes the first column and row of its neighbours, or repeats its own edge", () => {
  const centre = new Float32Array(GRID * GRID).fill(10);
  const right = new Float32Array(GRID * GRID).fill(20);
  const below = new Float32Array(GRID * GRID).fill(30);
  const corner = new Float32Array(GRID * GRID).fill(40);
  const grid = assembleGrid(centre, right, below, corner);
  assert.equal(grid.length, SIZE * SIZE);
  assert.deepEqual([grid[0], grid[GRID], grid[GRID * SIZE], grid[SIZE * SIZE - 1]], [10, 20, 30, 40]);
  const alone = assembleGrid(centre, null, null, null);
  assert.ok(alone.every((value) => value === 10), "the sea around: the edge is repeated, no made-up cliff");
});

test("a 512-pixel tile is sampled every second pixel", () => {
  const rgba = terrariumPixels(512, (x, y) => x + 1000 * y);
  const heights = sampleTile(rgba, 512);
  assert.equal(heights.length, GRID * GRID);
  assert.equal(heights[0], 0);
  assert.equal(heights[1], 2);
  assert.equal(heights[GRID], 2000);
  assert.equal(sampleTile(terrariumPixels(256, () => 750), 256)[GRID * GRID - 1], 750);
});

test("the maker reads a tile and its neighbours once, makes nothing at sea, and keeps a bounded number", async () => {
  const asked: string[] = [];
  const read = async (z: number, x: number, y: number): Promise<ArrayBuffer | undefined> => {
    asked.push(`${z}/${x}/${y}`);
    return x === 9 ? undefined : new Uint8Array([z, x, y]).buffer;    // x 9: the sea
  };
  // The made-up "image": a cone whose middle sits where the tile's x says.
  const decode = async (data: ArrayBuffer) => {
    const [, x] = new Uint8Array(data);
    return { rgba: terrariumPixels(64, (px, py) => Math.max(0, 1000 - 40 * Math.hypot(px - 32 + (x! - 1) * 64, py - 32))), width: 64 };
  };
  const maker = new ContourMaker(read, decode, 8);
  const layer = new VectorTile(new Pbf(await maker.tile(8, 1, 1))).layers[CONTOUR_LAYER]!;
  assert.ok(layer.length >= 3);
  assert.deepEqual(asked.sort(), ["8/1/1", "8/1/2", "8/2/1", "8/2/2"]);
  asked.length = 0;
  await maker.tile(8, 1, 1);
  assert.deepEqual(asked, [], "kept");
  assert.equal((await maker.tile(8, 9, 1)).length, 0, "the sea: an empty tile");
  // The edge of the world: the row below does not exist; x wraps round.
  asked.length = 0;
  await maker.tile(1, 1, 1);
  assert.deepEqual(asked.sort(), ["1/0/1", "1/1/1"]);
  for (let x = 20; x < 20 + KEEP_TILES * 2; x++) await maker.tile(8, x, 3);
  asked.length = 0;
  await maker.tile(8, 1, 1);
  assert.ok((asked as string[]).includes("8/1/1"), "an old tile was let go");
});

test("the worker's queue: a few tiles at once, in order; a tile given up before its turn is never made", async () => {
  const queue = new TileQueue(2);
  const started: number[] = [];
  const finish = new Map<number, () => void>();
  const job = (id: number) => (): Promise<void> => {
    started.push(id);
    return new Promise<void>((resolve) => finish.set(id, resolve));
  };
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  };
  for (let id = 1; id <= 5; id++) queue.add(id, job(id));
  assert.deepEqual(started, [1, 2], "two at once");
  assert.deepEqual(queue.sizes, { waiting: 3, running: 2 });
  assert.equal(queue.cancel(3), true, "3 had not started: dropped");
  assert.equal(queue.cancel(1), false, "1 is running: it finishes");
  finish.get(1)!();
  await settle();
  assert.deepEqual(started, [1, 2, 4]);
  // A job that fails, even before it returns a promise, frees its place.
  queue.add(6, () => { throw new Error("broken"); });
  queue.add(7, () => Promise.reject(new Error("broken too")));
  queue.add(8, job(8));
  finish.get(2)!();
  finish.get(4)!();
  await settle();
  assert.deepEqual(started, [1, 2, 4, 5, 8], "6 and 7 failed and let 8 start");
  finish.get(5)!();
  finish.get(8)!();
  await settle();
  assert.deepEqual(queue.sizes, { waiting: 0, running: 0 });
});

test("across the 180° line: the last tile of a row takes its neighbour from x = 0, and the lines meet there", async () => {
  // A made-up steep hill just east of the 180° line, zoom 2: mostly in tile x = 0, its west side in tile x = 3.
  // Off-centre, so the line's own heights matter: the tile's own edge repeated would end the lines elsewhere.
  const z = 2, side = 2 ** z, width = GRID, world = side * width, middle = 8;
  const height = (global: number, row: number): number => {
    const across = ((global - middle + world * 1.5) % world) - world / 2;
    return Math.max(0, 1000 - 10 * Math.hypot(across, row - 128));
  };
  const read = async (_z: number, x: number, y: number): Promise<ArrayBuffer | undefined> =>
    (y === 1 && x < side ? new Uint8Array([x]).buffer : undefined);   // only row 1 has land; no x beyond the world
  const decode = async (data: ArrayBuffer) => {
    const [x] = new Uint8Array(data);
    return { rgba: terrariumPixels(width, (px, py) => height(x! * width + px, py)), width };
  };
  const maker = new ContourMaker(read, decode, z);                       // 100 m lines
  /** Where each height's lines touch one side of a tile (x = `at`, in tile units): the y values, sorted. */
  const touches = async (x: number, at: number): Promise<Map<number, number[]>> => {
    const layer = new VectorTile(new Pbf(await maker.tile(z, x, 1))).layers[CONTOUR_LAYER]!;
    const found = new Map<number, number[]>();
    for (let index = 0; index < layer.length; index++) {
      const feature = layer.feature(index);
      for (const line of feature.loadGeometry()) {
        for (const end of [line[0]!, line.at(-1)!]) {
          if (end.x !== at) continue;
          const ele = feature.properties.ele as number;
          found.set(ele, [...(found.get(ele) ?? []), end.y].sort((one, other) => one - other));
        }
      }
    }
    return found;
  };
  const east = await touches(side - 1, EXTENT);                        // the right side of the last tile
  const west = await touches(0, 0);                                    // the left side of the first
  assert.deepEqual([...east.keys()].sort((a, b) => a - b), [100, 200, 300, 400, 500, 600, 700, 800, 900]);
  assert.deepEqual([...east.keys()].sort(), [...west.keys()].sort());
  for (const [ele, ys] of east) {
    assert.equal(ys.length, 2, `${ele} m: a ring cut in two by the line`);
    ys.forEach((y, at) => assert.ok(Math.abs(y - west.get(ele)![at]!) <= 1, `${ele} m meets at ${y} and ${west.get(ele)}`));
  }
  // The 500 m ring (50 grid steps round the middle, 8 steps east of the line), 16 tile units a step.
  const off = Math.sqrt(50 ** 2 - middle ** 2);
  east.get(500)!.forEach((y, at) => assert.ok(Math.abs(y - (128 + (at ? off : -off)) * 16) <= 4, `500 m at ${y}`));
});
