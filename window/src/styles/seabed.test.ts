// Tests of the sea floor's styles (docs/ARCHITECTURE.md, "Seabed (Map
// library)"): the Seabed look's sources and the order of its layers (the
// street map's water lines, borders and names on top), the depth colours and
// contours, its land with and without a terrain pack, and the Terrain look's
// sea floor beneath its land. Run with "npm test". Every pack here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Pack } from "../protocol";
import { wxBeforeLayer } from "../wxlogic";
import {
  DEPTH_BANDS, DEPTHS, depthLabels, SEA_CONTOURS_FROM, SEABED_CONTOURS, SEABED_DEM, seabedTileFailed,
} from "./depths";
import { seabedStyle, seabedStyleLayers } from "./seabed";
import { SOURCE } from "./street";
import { TERRAIN_CONTOURS, TERRAIN_DEM, terrainStyle } from "./terrain";

const ORIGIN = "http://127.0.0.1:8765";
const street: Pack = {
  id: "world-z11", file: "world-z11.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 11, bytes: 8_120_679_024,
};
const seabed: Pack = {
  id: "seabed-z7", file: "seabed-z7.pmtiles", kind: "seabed", tiles: "webp", minzoom: 0, maxzoom: 7, bytes: 1_600_000_000,
};
const terrain: Pack = {
  id: "terrain-z8", file: "terrain-z8.pmtiles", kind: "terrain", tiles: "webp", minzoom: 0, maxzoom: 8, bytes: 3_200_000_000,
};
const ids = (style: { layers: { id: string }[] }): string[] => style.layers.map((layer) => layer.id);

test("the Seabed look's sources: the street map, the depths, and the depth contours worked out in the page", () => {
  const style = seabedStyle(street, seabed, undefined, { contours: true, tints: true }, ORIGIN);
  assert.deepEqual(Object.keys(style.sources), [SOURCE, SEABED_DEM, SEABED_CONTOURS]);
  assert.deepEqual(style.sources[SEABED_DEM], {
    type: "raster-dem", url: `pmtiles://${ORIGIN}/packs/seabed-z7.pmtiles?v=1600000000`, encoding: "terrarium", tileSize: 512,
  });
  assert.deepEqual(style.sources[SEABED_CONTOURS], {
    type: "vector", tiles: ["contour://seabed-z7.pmtiles@1600000000/sea/{z}/{x}/{y}"], minzoom: SEA_CONTOURS_FROM, maxzoom: 7,
  });
  // The light look's symbols; every address is this PC's own (or the page's own contour protocol).
  assert.equal(style.sprite, `${ORIGIN}/packs/assets/sprites/v4/light`);
  for (const url of JSON.stringify(style).match(/\b[a-z]+:\/\/[^"\\\s]*/g) ?? []) {
    assert.ok(url.startsWith(`${ORIGIN}/`) || url.startsWith(`pmtiles://${ORIGIN}/`) || url.startsWith("contour://"), url);
  }
  // Contours off: neither asked for nor drawn.
  const plain = seabedStyle(street, seabed, undefined, { contours: false, tints: true }, ORIGIN);
  assert.deepEqual(Object.keys(plain.sources), [SOURCE, SEABED_DEM]);
  assert.ok(!ids(plain).some((id) => id.startsWith("seabed-contour")));
});

test("the Seabed look's layers: land, water, the sea floor on it, then roads, borders and every label on top", () => {
  const order = ids(seabedStyle(street, seabed, undefined, { contours: true, tints: true }, ORIGIN));
  const at = (id: string): number => {
    const found = order.indexOf(id);
    assert.ok(found >= 0, `no layer ${id}`);
    return found;
  };
  assert.ok(at("earth") < at("water") && at("water") < at("seabed-depths"));
  assert.ok(at("seabed-depths") < at("seabed-hillshade") && at("seabed-hillshade") < at("seabed-contours-1000"));
  assert.ok(at("seabed-contours-200") < at("roads_highway") && at("roads_highway") < at("boundaries_country"));
  // The depths' labels under the street map's names: the water's names, the islands', the places' on top.
  assert.ok(at("boundaries_country") < at("seabed-contour-labels"));
  for (const id of ["water_label_ocean", "earth_label_islands", "places_locality"]) {
    assert.ok(at(id) > at("seabed-contour-labels"), `${id} is not on top`);
  }
  assert.equal(order.at(-1), "places_country");
  // No terrain pack: the plain street land, none of the terrain's layers.
  assert.ok(!order.some((id) => id.startsWith("terrain-")));
  // The weather colours and the night side go in under the borders, over every road, as in the other looks.
  const layers = seabedStyleLayers({ contours: true, tints: true }, false);
  assert.match(wxBeforeLayer(layers) ?? "", /^boundaries/);
});

test("on the land: the terrain pack's shading and colours when one is installed, under the water", () => {
  const style = seabedStyle(street, seabed, terrain, { contours: true, tints: true }, ORIGIN);
  assert.deepEqual(Object.keys(style.sources), [SOURCE, SEABED_DEM, SEABED_CONTOURS, TERRAIN_DEM]);
  assert.ok(!(TERRAIN_CONTOURS in style.sources), "the land's contours belong to the Terrain look");
  const order = ids(style);
  assert.ok(order.indexOf("terrain-tints") < order.indexOf("water"));
  assert.ok(order.indexOf("terrain-hillshade") < order.indexOf("water"));
  assert.ok(order.indexOf("water") < order.indexOf("seabed-depths"));
  const untinted = ids(seabedStyle(street, seabed, terrain, { contours: true, tints: false }, ORIGIN));
  assert.ok(!untinted.includes("terrain-tints") && untinted.includes("terrain-hillshade"));
});

test("the depth colours run from clear at 0 m to a deep navy at 11,000 m; contours every 1,000 m then every 200 m", () => {
  const heights = DEPTHS.filter((one): one is number => typeof one === "number");
  assert.equal(heights[0], -11000);
  assert.equal(heights.at(-1), 0);
  assert.deepEqual([...heights].sort((a, b) => a - b), heights, "the ramp's depths in order");
  assert.match(String(DEPTHS.at(-1)), /rgba\(.*, 0\)$/, "the land (0 m) is clear");
  assert.deepEqual(DEPTH_BANDS, [[SEA_CONTOURS_FROM, 5, 1000], [5, 24, 200]]);
  const style = seabedStyle(street, seabed, undefined, { contours: true, tints: true }, ORIGIN);
  for (const layer of style.layers.filter((one) => one.id.startsWith("seabed-contours-"))) {
    // Only below the sea: the 0 m line is the coast, drawn by the street map.
    assert.match(JSON.stringify((layer as { filter: unknown }).filter), /\["<",\["get","ele"\],0\]/, layer.id);
  }
  // The index lines are labelled in metres.
  const [label] = depthLabels();
  assert.ok(label && label.type === "symbol");
  assert.deepEqual(label.layout?.["text-field"], ["concat", ["to-string", ["get", "ele"]], " m"]);
  assert.match(JSON.stringify(label.filter), /1000/);
});

test("the Terrain look draws the sea floor beneath its land with a seabed pack and the switch on", () => {
  const withSea = terrainStyle(street, terrain, { contours: true, tints: true }, ORIGIN, seabed);
  assert.deepEqual(Object.keys(withSea.sources), [SOURCE, TERRAIN_DEM, SEABED_DEM, TERRAIN_CONTOURS]);
  const order = ids(withSea);
  assert.ok(order.indexOf("terrain-hillshade") < order.indexOf("water"));
  assert.ok(order.indexOf("water") < order.indexOf("seabed-depths"));
  assert.ok(order.indexOf("seabed-hillshade") < order.indexOf("roads_highway"));
  assert.ok(!order.some((id) => id.startsWith("seabed-contour")), "no depth contours in the Terrain look");
  const off = terrainStyle(street, terrain, { contours: true, tints: true, seabed: false }, ORIGIN, seabed);
  assert.ok(!(SEABED_DEM in off.sources) && !ids(off).some((id) => id.startsWith("seabed-")));
  const none = terrainStyle(street, terrain, { contours: true, tints: true }, ORIGIN);
  assert.ok(!(SEABED_DEM in none.sources) && !ids(none).some((id) => id.startsWith("seabed-")));
});

test("a failed tile of the sea floor counts towards 'looks damaged'; a tile given up, or another source, does not", () => {
  const tile = { tileID: "made up" };
  assert.equal(seabedTileFailed({ sourceId: SEABED_DEM, tile, error: { name: "Error" } }), true);
  assert.equal(seabedTileFailed({ sourceId: SEABED_CONTOURS, tile, error: { name: "Error" } }), true);
  assert.equal(seabedTileFailed({ sourceId: SEABED_DEM, tile, error: { name: "AbortError" } }), false);
  assert.equal(seabedTileFailed({ sourceId: SEABED_DEM, error: { name: "Error" } }), false);
  assert.equal(seabedTileFailed({ sourceId: TERRAIN_DEM, tile, error: { name: "Error" } }), false);
});
