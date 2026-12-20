// Tests of where the looks read their maps (docs/ARCHITECTURE.md, "Maps from
// your server"): a pack on this PC through its PMTiles address, a map of the
// user's own MAATS server as plain tiles on the engine's own address, never an
// address outside this machine. Run with "npm test". Every pack here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { Pack, ServerPack } from "../protocol";
import { SATELLITE, SATELLITE_SEA, satelliteStyle } from "./satellite";
import { seabedStyle } from "./seabed";
import { packKey, packSource, SOURCE, streetStyle } from "./street";
import { terrainStyle } from "./terrain";

const ORIGIN = "http://127.0.0.1:8765";
const local: Pack = { id: "world-z5", file: "world-z5.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 5,
  bytes: 1234 };
const terrain: Pack = { id: "terrain-z7", file: "terrain-z7.pmtiles", kind: "terrain", tiles: "webp", minzoom: 0, maxzoom: 7,
  bytes: 99 };
const seabed: Pack = { id: "seabed-z7", file: "seabed-z7.pmtiles", kind: "seabed", tiles: "webp", minzoom: 0, maxzoom: 7,
  bytes: 98 };
const serverStreet: ServerPack = {
  id: "server-street", file: null, kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 13, bytes: null, catalog: null,
  build: "20261215", via: "server", tile_url: "/maptiles/street/{z}/{x}/{y}.mvt?b=20261215", tile_size: 512,
  credit: "made up", link: "", licence: "made up",
};
const serverSatellite: ServerPack = { ...serverStreet, id: "server-satellite", kind: "satellite", tiles: "webp", maxzoom: 10,
  tile_url: "/maptiles/satellite/{z}/{x}/{y}.webp?b=20261215" };

const outside = (style: unknown): string[] => (JSON.stringify(style).match(/\b(?:https?|wss?):\/\/[^"\\\s]*/g) ?? [])
  .filter((url) => !url.startsWith(`${ORIGIN}/`));

test("a pack on this PC is read through its PMTiles address; a server map as tiles on the engine's own address", () => {
  assert.deepEqual(packSource(ORIGIN, local), { url: `pmtiles://${ORIGIN}/packs/world-z5.pmtiles?v=1234` });
  assert.deepEqual(packSource(ORIGIN, serverStreet), {
    tiles: [`${ORIGIN}/maptiles/street/{z}/{x}/{y}.mvt?b=20261215`], minzoom: 0, maxzoom: 13 });
  assert.equal(packKey(local), "world-z5.pmtiles 1234");
  assert.equal(packKey(serverStreet), "server-street /maptiles/street/{z}/{x}/{y}.mvt?b=20261215");
  // A new build is a new key: the style is built again.
  assert.notEqual(packKey({ ...serverStreet, tile_url: "/maptiles/street/{z}/{x}/{y}.mvt?b=20270101" }), packKey(serverStreet));
});

test("every look draws the server's street map from the engine, and Satellite its photos; nothing from outside", () => {
  const ops = streetStyle("ops", serverStreet, ORIGIN);
  assert.deepEqual(ops.sources[SOURCE], { type: "vector", tiles: [`${ORIGIN}/maptiles/street/{z}/{x}/{y}.mvt?b=20261215`],
    minzoom: 0, maxzoom: 13 });
  const photos = satelliteStyle(serverStreet, serverSatellite, ORIGIN);
  const tiles = [`${ORIGIN}/maptiles/satellite/{z}/{x}/{y}.webp?b=20261215`];
  assert.deepEqual(photos.sources[SATELLITE], { type: "raster", tiles, minzoom: 0, maxzoom: 10, tileSize: 512 });
  assert.deepEqual(photos.sources[SATELLITE_SEA], { type: "raster", tiles, minzoom: 0, maxzoom: 8, tileSize: 512 });
  // The server's street map under this PC's photos, and the other way round.
  assert.deepEqual(satelliteStyle(local, serverSatellite, ORIGIN).sources[SOURCE],
    { type: "vector", url: `pmtiles://${ORIGIN}/packs/world-z5.pmtiles?v=1234` });
  const land = terrainStyle(serverStreet, terrain, { contours: false, tints: true }, ORIGIN);
  assert.equal((land.sources[SOURCE] as { tiles: string[] }).tiles[0], `${ORIGIN}/maptiles/street/{z}/{x}/{y}.mvt?b=20261215`);
  const sea = seabedStyle(serverStreet, seabed, undefined, { contours: true, tints: true }, ORIGIN);
  assert.equal((sea.sources[SOURCE] as { tiles: string[] }).tiles[0], `${ORIGIN}/maptiles/street/{z}/{x}/{y}.mvt?b=20261215`);
  for (const style of [ops, photos, land, sea]) assert.deepEqual(outside(style), []);
});
