// Tests of the Terrain look's style (docs/ARCHITECTURE.md, "Terrain"): its
// sources, the order of its layers (the street map's names and borders on
// top), the two switches, and that the four street looks are unchanged. Run
// with "npm test". Every pack here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Pack } from "../protocol";
import { wxBeforeLayer } from "../wxlogic";
import { SOURCE, streetLayers, streetStyle } from "./street";
import {
  CONTOUR_BANDS, CONTOURS_FROM, TERRAIN_CONTOURS, TERRAIN_DEM, terrainStyle, terrainStyleLayers, terrainTileFailed, TINTS,
  TINTS_OPACITY,
} from "./terrain";

const ORIGIN = "http://127.0.0.1:8765";
const street: Pack = { id: "world-z11", file: "world-z11.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 11, bytes: 8_120_679_024 };
const terrain: Pack = { id: "terrain-z8", file: "terrain-z8.pmtiles", kind: "terrain", tiles: "webp", minzoom: 0, maxzoom: 8, bytes: 3_200_000_000 };
const ids = (style: ReturnType<typeof terrainStyle>): string[] => style.layers.map((layer) => layer.id);

test("the sources: the street map, the terrain heights, and the contour lines worked out in the page", () => {
  const style = terrainStyle(street, terrain, { contours: true, tints: true }, ORIGIN);
  assert.deepEqual(Object.keys(style.sources), [SOURCE, TERRAIN_DEM, TERRAIN_CONTOURS]);
  assert.deepEqual(style.sources[SOURCE], { type: "vector", url: `pmtiles://${ORIGIN}/packs/world-z11.pmtiles?v=8120679024` });
  assert.deepEqual(style.sources[TERRAIN_DEM], {
    type: "raster-dem", url: `pmtiles://${ORIGIN}/packs/terrain-z8.pmtiles?v=3200000000`, encoding: "terrarium", tileSize: 512,
  });
  assert.deepEqual(style.sources[TERRAIN_CONTOURS], {
    type: "vector", tiles: ["contour://terrain-z8.pmtiles@3200000000/{z}/{x}/{y}"], minzoom: CONTOURS_FROM, maxzoom: 8,
  });
  // Fonts and symbols from this PC only; every address is the engine's (or the page's own contour protocol).
  assert.equal(style.glyphs, `${ORIGIN}/packs/assets/fonts/{fontstack}/{range}.pbf`);
  assert.equal(style.sprite, `${ORIGIN}/packs/assets/sprites/v4/light`);
  for (const url of JSON.stringify(style).match(/\b[a-z]+:\/\/[^"\\\s]*/g) ?? []) {
    assert.ok(url.startsWith(`${ORIGIN}/`) || url.startsWith(`pmtiles://${ORIGIN}/`) || url.startsWith("contour://"), url);
  }
});

test("the layers: land, then tints, hillshade and contours, then water, roads, borders, and every label on top", () => {
  const style = terrainStyle(street, terrain, { contours: true, tints: true }, ORIGIN);
  const order = ids(style);
  const at = (id: string): number => {
    const found = order.indexOf(id);
    assert.ok(found >= 0, `no layer ${id}`);
    return found;
  };
  assert.ok(at("earth") < at("terrain-tints") && at("landcover") < at("terrain-tints"));
  assert.ok(at("terrain-tints") < at("terrain-hillshade") && at("terrain-hillshade") < at("terrain-contours-500"));
  assert.ok(at("terrain-contours-100") < at("water"), "the water lies over the relief");
  assert.ok(at("water") < at("roads_highway") && at("roads_highway") < at("boundaries_country"));
  // The labels: the contour heights first, then every label of the street map, the place names last of all.
  const firstStreetLabel = style.layers.findIndex((layer) => layer.type === "symbol" && layer.source === SOURCE);
  assert.ok(at("boundaries_country") < at("terrain-contour-labels-1000"));
  assert.ok(at("terrain-contour-labels-500") < firstStreetLabel);
  assert.equal(order.at(-1), "places_country");
  for (const id of ["places_locality", "places_region", "water_label_ocean", "earth_label_islands", "roads_labels_major"]) {
    assert.ok(at(id) > at("terrain-hillshade") && at(id) > at("terrain-contours-100"), `${id} is not on top`);
  }
  // The look is about the land: no small roads, buildings or points of interest.
  for (const gone of ["roads_minor", "roads_minor_service", "roads_other", "buildings", "pois", "address_label",
    "roads_labels_minor", "roads_oneway", "roads_tunnels_minor", "roads_bridges_other"]) {
    assert.ok(!order.includes(gone), `${gone} is still drawn`);
  }
  for (const kept of ["roads_major", "roads_link", "roads_rail", "boundaries"]) assert.ok(order.includes(kept), kept);
});

test("the hillshade (igor), the gentle height colours and the contour bands by zoom", () => {
  const style = terrainStyle(street, terrain, { contours: true, tints: true }, ORIGIN);
  const layer = (id: string) => style.layers.find((one) => one.id === id) as { type: string; paint: Record<string, unknown>;
    minzoom?: number; maxzoom?: number; filter?: unknown; source?: string; layout?: Record<string, unknown> };
  assert.equal(layer("terrain-hillshade").type, "hillshade");
  assert.equal(layer("terrain-hillshade").paint["hillshade-method"], "igor");
  assert.equal(layer("terrain-tints").type, "color-relief");
  assert.equal(layer("terrain-tints").paint["color-relief-opacity"], TINTS_OPACITY);
  assert.ok(TINTS_OPACITY < 0.35);
  assert.deepEqual(layer("terrain-tints").paint["color-relief-color"], ["interpolate", ["linear"], ["elevation"], ...TINTS]);
  // Heights rise: greens, then browns, then white.
  const heights = TINTS.filter((one): one is number => typeof one === "number");
  assert.deepEqual(heights, [...heights].sort((a, b) => a - b));
  assert.deepEqual(CONTOUR_BANDS.map(([, , step]) => step), [500, 200, 100]);
  for (const [from, to, step] of CONTOUR_BANDS) {
    const band = layer(`terrain-contours-${step}`);
    assert.deepEqual([band.minzoom, band.maxzoom, band.source], [from, to, TERRAIN_CONTOURS]);
    assert.deepEqual(band.filter, ["==", ["%", ["get", "ele"], step], 0]);
  }
  assert.equal(layer("terrain-contours-500").minzoom, CONTOURS_FROM);
  assert.deepEqual(layer("terrain-contour-labels-500").layout?.["text-font"], ["Noto Sans Regular"]);
});

test("the two switches: contour lines and height colours each come and go alone", () => {
  const all = ids(terrainStyle(street, terrain, { contours: true, tints: true }, ORIGIN));
  const noContours = terrainStyle(street, terrain, { contours: false, tints: true }, ORIGIN);
  const noTints = terrainStyle(street, terrain, { contours: true, tints: false }, ORIGIN);
  const neither = terrainStyle(street, terrain, { contours: false, tints: false }, ORIGIN);
  // Contours off: no contour layer and no contour source at all, so nothing is worked out.
  assert.ok(!ids(noContours).some((id) => id.startsWith("terrain-contour")));
  assert.ok(!(TERRAIN_CONTOURS in noContours.sources));
  assert.ok(ids(noContours).includes("terrain-tints"));
  assert.ok(!ids(noTints).includes("terrain-tints"));
  assert.ok(ids(noTints).includes("terrain-contours-100") && TERRAIN_CONTOURS in noTints.sources);
  // The hillshade and the street map stay whatever the switches say.
  for (const style of [noContours, noTints, neither]) {
    assert.ok(ids(style).includes("terrain-hillshade") && ids(style).includes("places_country"));
    assert.deepEqual(ids(style), all.filter((id) => ids(style).includes(id)), "the order never changes");
  }
  assert.deepEqual(ids(neither).filter((id) => id.startsWith("terrain-")), ["terrain-hillshade"]);
});

test("the four street looks are what they were, and never hold anything of the terrain", () => {
  for (const look of ["ops", "dark", "light", "neon"] as const) {
    const style = streetStyle(look, street, ORIGIN);
    assert.deepEqual(Object.keys(style.sources), [SOURCE]);
    assert.deepEqual(style.layers, streetLayers(look));
    assert.ok(!style.layers.some((layer) => layer.id.startsWith("terrain")));
    assert.equal(style.sprite, `${ORIGIN}/packs/assets/sprites/v4/${look === "light" || look === "neon" ? "light" : "dark"}`);
  }
  // The ops and neon looks keep places and waters only, as before.
  assert.ok(!streetLayers("ops").some((layer) => layer.id === "pois" || layer.id === "roads_labels_major"));
  assert.ok(streetLayers("light").some((layer) => layer.id === "pois"));
});

test("every road, bridges too, lies under the point the weather colours and the night side go in, in every look", () => {
  const looks = {
    ops: streetLayers("ops"), dark: streetLayers("dark"), light: streetLayers("light"), neon: streetLayers("neon"),
    terrain: terrainStyleLayers({ contours: true, tints: true }),
  };
  for (const [look, layers] of Object.entries(looks)) {
    const order = layers.map((layer) => layer.id);
    const before = wxBeforeLayer(layers);
    assert.ok(before && /^boundaries/.test(before), `${look}: the colours go in before ${before}`);
    const at = order.indexOf(before ?? "");
    const roadsOver = layers.slice(at).filter((layer) => /^roads_/.test(layer.id) && layer.type !== "symbol").map((layer) => layer.id);
    assert.deepEqual(roadsOver, [], `${look}: roads over the night side and the weather colours`);
    // The bridges are still drawn, over the other roads, in the street map's own order.
    const bridges = order.filter((id) => id.startsWith("roads_bridges_"));
    assert.ok(bridges.includes("roads_bridges_highway") && bridges.includes("roads_bridges_major"), look);
    assert.ok(order.indexOf("roads_highway") < order.indexOf(bridges[0] ?? ""), look);
    assert.deepEqual(bridges, order.slice(at - bridges.length, at), `${look}: the bridges are not just under the borders`);
  }
  assert.equal(looks.light.filter((layer) => layer.id.startsWith("roads_bridges_")).length, 10);
});

test("a failed tile of the terrain map counts towards 'looks damaged'; a tile given up, or another source, does not", () => {
  const tile = { tileID: "made up" };
  const broken = { name: "Error", message: "Could not load image" };
  assert.equal(terrainTileFailed({ sourceId: TERRAIN_DEM, tile, error: broken }), true);
  assert.equal(terrainTileFailed({ sourceId: TERRAIN_CONTOURS, tile, error: broken }), true);
  assert.equal(terrainTileFailed({ sourceId: TERRAIN_DEM, tile, error: { name: "AbortError" } }), false);
  assert.equal(terrainTileFailed({ sourceId: TERRAIN_DEM, error: broken }), false, "the source itself, not a tile");
  assert.equal(terrainTileFailed({ sourceId: SOURCE, tile, error: broken }), false, "the street map");
  assert.equal(terrainTileFailed({ tile, error: broken }), false);
});
