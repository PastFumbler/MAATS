// Tests of the globe's plain rules (docs/ARCHITECTURE.md, "Globe"): the
// setting as the page reads it, the air round the ball for each look, the
// style carrying both, and which side of the ball faces the viewer, against
// figures worked out by hand. Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import type { StyleSpecification } from "maplibre-gl";

import {
  AIR, AIR_GONE_ZOOM, ALL_SEEN, GLOBE_FLAT_FROM_ZOOM, horizonOf, ICE_BAND, ICE_BAND_FROM, iceColourOf,
  isNearSide, otherProjection, projectionOf, skyFor, withProjection,
} from "./globelogic";
import type { Settings } from "./protocol";
import { satelliteStyleLayers } from "./styles/satellite";
import { streetLayers } from "./styles/street";
import { terrainStyleLayers } from "./styles/terrain";

test("the setting: only 'globe' is the globe; anything else, or nothing (an older engine), is the flat map", () => {
  assert.equal(projectionOf({ projection: "globe" }), "globe");
  assert.equal(projectionOf({ projection: "mercator" }), "mercator");
  assert.equal(projectionOf({}), "mercator");
  assert.equal(projectionOf(null), "mercator");
  assert.equal(projectionOf(undefined), "mercator");
  assert.equal(projectionOf({ projection: "Globe" as unknown as Settings["projection"] }), "mercator");
  assert.equal(otherProjection("globe"), "mercator");
  assert.equal(otherProjection("mercator"), "globe");
});

test("the air: every look has its own, it fades with the zoom and is gone from zoom 6", () => {
  for (const look of ["ops", "satellite", "terrain", "seabed", "none"] as const) {
    const blend = skyFor(look)["atmosphere-blend"] as unknown[];
    assert.deepEqual(blend.slice(0, 3), ["interpolate", ["linear"], ["zoom"]]);
    const [z0, a0, z3, a3, zGone, aGone] = blend.slice(3) as number[];
    assert.deepEqual([z0, z3, zGone, aGone], [0, 3, AIR_GONE_ZOOM, 0]);
    assert.equal(a0, AIR[look]);
    assert.ok(a3! < a0! && a3! > 0, `${look}: ${a3} at zoom 3`);
    assert.ok(a0! > 0 && a0! <= 1);
  }
  // The brighter looks carry more air than Operations, where a strong glow would glare.
  assert.ok(AIR.terrain > AIR.satellite && AIR.satellite > AIR.ops);
  assert.equal(AIR.satellite, 0.5);
});

test("a style keeps all it had and gains the projection and the sky", () => {
  const style: StyleSpecification = {
    version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#000" } }],
  };
  const globe = withProjection(style, "globe", "satellite");
  assert.deepEqual(globe.projection, { type: "globe" });
  assert.deepEqual(globe.sky, skyFor("satellite"));
  assert.equal(globe.layers, style.layers);
  assert.equal(globe.version, 8);
  assert.deepEqual(withProjection(style, "mercator", "ops").projection, { type: "mercator" });
  assert.equal(style.projection, undefined, "the style built is not changed");
  // No street map (no landcover, no water): no ice band, the layers as they were.
  assert.equal(globe.sources[ICE_BAND], undefined);
});

test("on the ball a street map gets the Antarctic ice band in the look's ice, above the water; the flat map nothing", () => {
  // Operations, and the Light street layers (drawn only inside the Satellite look).
  const ice: Record<string, string> = { ops: "#161e27", light: "rgba(255, 255, 255, 1)" };
  for (const look of ["ops", "light"] as const) {
    const style: StyleSpecification = { version: 8, sources: {}, layers: streetLayers(look) };
    assert.equal(iceColourOf(style.layers), ice[look], look);
    const made = withProjection(style, "globe", look === "light" ? "satellite" : look);
    const ids = made.layers.map((layer) => layer.id);
    assert.equal(ids.indexOf(ICE_BAND), ids.indexOf("water") + 1, `${look}: the band lies directly above the water`);
    assert.equal(made.layers.length, style.layers.length + 1);
    const band = made.layers[ids.indexOf(ICE_BAND)]!;
    assert.equal((band.paint as Record<string, unknown>)["fill-color"], ice[look]);
    const source = made.sources[ICE_BAND] as { type: string; data: { geometry: { coordinates: number[][][] } } };
    assert.equal(source.type, "geojson");
    const lats = source.data.geometry.coordinates[0]!.map(([, lat]) => lat!);
    const lons = source.data.geometry.coordinates[0]!.map(([lon]) => lon!);
    assert.deepEqual([Math.min(...lats), Math.max(...lats)], [-86, ICE_BAND_FROM]);
    assert.deepEqual([Math.min(...lons), Math.max(...lons)], [-180, 180], "all the way round");
    assert.equal(style.layers.length, streetLayers(look).length, "the style built is not changed");
    // The flat map: the same layers and sources as before the globe.
    const flat = withProjection(style, "mercator", look === "light" ? "satellite" : look);
    assert.equal(flat.layers, style.layers);
    assert.equal(flat.sources, style.sources);
  }
  // The Terrain look too (its land, then the terrain, then the water: the band above the water).
  const terrain = withProjection({ version: 8, sources: {}, layers: terrainStyleLayers({ contours: true, tints: true }) },
    "globe", "terrain");
  const terrainIds = terrain.layers.map((layer) => layer.id);
  assert.equal(terrainIds.indexOf(ICE_BAND), terrainIds.indexOf("water") + 1);
  assert.equal(iceColourOf(terrain.layers), "#ffffff");
  // The Satellite look: the band above its (Light) water, so under the photos.
  const satellite = withProjection({ version: 8, sources: {}, layers: satelliteStyleLayers({ from: 10, to: 11.5 }) },
    "globe", "satellite");
  const satelliteIds = satellite.layers.map((layer) => layer.id);
  assert.equal(satelliteIds.indexOf(ICE_BAND), satelliteIds.indexOf("water") + 1);
  assert.ok(satelliteIds.indexOf(ICE_BAND) < satelliteIds.indexOf("satellite-sea"));
  // A landcover layer of one colour, or none at all: no band (nothing is guessed).
  assert.equal(iceColourOf([{ id: "landcover", type: "fill", source: "x", paint: { "fill-color": "#123456" } }]), null);
  assert.equal(iceColourOf([]), null);
});

test("the horizon: the flat map sees everything; the ball sees the cap up to acos(radius / (radius + distance))", () => {
  assert.equal(horizonOf("mercator", 10, 30, 1.6, 768, 36.87), ALL_SEEN);
  assert.equal(horizonOf("globe", 10, 30, GLOBE_FLAT_FROM_ZOOM, 768, 36.87), ALL_SEEN);
  assert.equal(horizonOf("globe", 10, 30, 3, 0, 36.87), ALL_SEEN);
  assert.ok(isNearSide(ALL_SEEN, -170, -80));
  // Zoom 0 on the equator, 512-pixel tiles: radius 512 / 2 pi = 81.49 px; a 768-pixel window and
  // MapLibre's 36.87-degree field of view put the camera 0.5 / tan(18.435) x 768 = 1152 px away.
  const fov = 2 * Math.atan(1 / 3) * 180 / Math.PI;        // MapLibre's 36.87 degrees
  const h = horizonOf("globe", 0, 0, 0, 768, fov);
  const radius = 512 / (2 * Math.PI);
  assert.ok(Math.abs(h.cos - radius / (radius + 1152)) < 1e-9);
  assert.ok(Math.abs(Math.acos(h.cos) * 180 / Math.PI - 86.21) < 0.01, `${Math.acos(h.cos) * 180 / Math.PI}`);
  assert.ok(Math.abs(h.x) < 1e-12 && Math.abs(h.y) < 1e-12 && Math.abs(h.z - 1) < 1e-12);
  // So 86 degrees east is seen and 87 is not; nor is the other side of the earth.
  assert.ok(isNearSide(h, 86, 0) && !isNearSide(h, 87, 0) && !isNearSide(h, 180, 0) && isNearSide(h, 0, 86));
  // The ball grows with the zoom, and grows faster away from the equator (MapLibre keeps the middle's
  // scale that of the flat map): less of it is seen.
  const z3 = horizonOf("globe", 0, 0, 3, 768, fov);
  const z3north = horizonOf("globe", 0, 60, 3, 768, fov);
  assert.ok(z3.cos > h.cos && z3north.cos > z3.cos);
  // At 60 N the radius doubles: 8 x 81.49 x 2 = 1303.9 px.
  const r60 = 8 * radius * 2;
  assert.ok(Math.abs(z3north.cos - r60 / (r60 + 1152)) < 1e-9);
  // Past Web Mercator's edge the ball is sized as at the edge.
  assert.equal(horizonOf("globe", 0, 89, 3, 768, fov).cos, horizonOf("globe", 0, 85.051129, 3, 768, fov).cos);
});

test("the near side follows the middle across the 180 degree line and over a pole", () => {
  const fov = 36.87;
  const pacific = horizonOf("globe", 179, 0, 1.6, 768, fov);
  assert.ok(isNearSide(pacific, -175, 10) && isNearSide(pacific, 175, -10));
  assert.ok(!isNearSide(pacific, 0, 0) && !isNearSide(pacific, 10, 45));
  const arctic = horizonOf("globe", 0, 85, 2, 768, fov);
  assert.ok(isNearSide(arctic, 180, 80), "just over the pole is seen");
  assert.ok(!isNearSide(arctic, 0, -60) && !isNearSide(arctic, 120, -10));
});
