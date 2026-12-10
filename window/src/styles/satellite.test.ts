// Tests of the Satellite look's style (docs/ARCHITECTURE.md, "Satellite
// (Map library)"): its sources on the one file, the order of its layers (the
// photos under the borders and names), the fade into the Light street layers,
// the names that switch in one move, and the tone the ships' and planes' ink
// follows. Run with "npm test". Every pack here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { LayerSpecification } from "maplibre-gl";

import type { Pack } from "../protocol";
import { hazardAreasBefore, wxBeforeLayer } from "../wxlogic";
import {
  FADE_SPAN, fadeOf, PHOTO_BORDER, PHOTO_GROUND, PHOTO_HALO, PHOTO_INK, PHOTO_SEA, PHOTO_WATER_INK, SATELLITE,
  SATELLITE_SEA, satelliteStyle, satelliteStyleLayers, satelliteTileFailed, SEA_MAXZOOM, toneAt,
} from "./satellite";
import { SOURCE, streetLayers } from "./street";

const ORIGIN = "http://127.0.0.1:8765";
const street: Pack = { id: "world-z11", file: "world-z11.pmtiles", kind: "basemap", tiles: "vector", minzoom: 0, maxzoom: 11, bytes: 8_120_679_024 };
const sat10: Pack = { id: "satellite-z10", file: "satellite-z10.pmtiles", kind: "satellite", tiles: "webp", minzoom: 0, maxzoom: 10, bytes: 9_119_200_000 };
const sat9: Pack = { ...sat10, id: "satellite-z9", file: "satellite-z9.pmtiles", maxzoom: 9, bytes: 2_849_300_000 };
type Paint = Record<string, unknown>;
const paint = (layer: LayerSpecification | undefined): Paint => (layer && "paint" in layer ? layer.paint as Paint : {});
const byId = (layers: LayerSpecification[], id: string): LayerSpecification | undefined => layers.find((one) => one.id === id);

test("the sources: the street map, and the photos twice on the one file (the open sea stops at zoom 8)", () => {
  const style = satelliteStyle(street, sat10, ORIGIN);
  assert.deepEqual(Object.keys(style.sources), [SOURCE, SATELLITE, SATELLITE_SEA]);
  assert.deepEqual(style.sources[SOURCE], { type: "vector", url: `pmtiles://${ORIGIN}/packs/world-z11.pmtiles?v=8120679024` });
  const url = `pmtiles://${ORIGIN}/packs/satellite-z10.pmtiles?v=9119200000`;
  assert.deepEqual(style.sources[SATELLITE], { type: "raster", url, tileSize: 512, maxzoom: 10 });
  assert.deepEqual(style.sources[SATELLITE_SEA], { type: "raster", url, tileSize: 512, maxzoom: SEA_MAXZOOM });
  assert.equal(SEA_MAXZOOM, 8);
  assert.equal((satelliteStyle(street, sat9, ORIGIN).sources[SATELLITE] as { maxzoom: number }).maxzoom, 9);
  // The light symbols and the fonts of this machine; nothing from the internet.
  assert.equal(style.sprite, `${ORIGIN}/packs/assets/sprites/v4/light`);
  for (const url of JSON.stringify(style).match(/\b(?:https?|wss?):\/\/[^"\\\s]*/g) ?? []) {
    assert.ok(url.startsWith(`${ORIGIN}/`), url);
  }
});

test("the order: the ground, the open sea, the photos, the borders, the names; nothing written under the photos", () => {
  const layers = satelliteStyleLayers(fadeOf(sat10));
  const ids = layers.map((layer) => layer.id);
  const sea = ids.indexOf(SATELLITE_SEA);
  const photos = ids.indexOf(SATELLITE);
  assert.equal(photos, sea + 1);
  assert.ok(ids.slice(0, sea).includes("water") && ids.slice(0, sea).includes("earth"));
  assert.equal(ids[0], "background");
  assert.ok(/^boundaries/.test(ids[photos + 1]!), "the borders directly over the photos");
  assert.ok(!layers.slice(0, photos).some((layer) => layer.type === "symbol" || /^boundaries/.test(layer.id)));
  // The weather colours, the night side, the hazards' and the airports' outlines go in over the photos, under the
  // borders and names.
  assert.equal(wxBeforeLayer(layers), ids[photos + 1]);
  assert.equal(hazardAreasBefore(layers), ids[photos + 1]);
  assert.ok(ids.includes("places_country") && ids.indexOf("places_country") > photos);
});

test("the Light street layers it draws are streetLayers('light')'s, in their order", () => {
  const light = streetLayers("light").map((layer) => layer.id);
  const drawn = satelliteStyleLayers(fadeOf(sat10)).map((layer) => layer.id).filter((id) => !id.startsWith("satellite"));
  assert.deepEqual(drawn, light, "every Light layer is kept: none of them ends before zoom 10");
});

test("the fade: the photos go from 10 to 11.5 (zoom-10 map) or 9 to 10.5 (zoom-9 map); the ground starts then", () => {
  assert.deepEqual(fadeOf(sat10), { from: 10, to: 11.5 });
  assert.deepEqual(fadeOf(sat9), { from: 9, to: 10.5 });
  assert.equal(FADE_SPAN, 1.5);
  for (const [pack, from, to] of [[sat10, 10, 11.5], [sat9, 9, 10.5]] as const) {
    const layers = satelliteStyleLayers(fadeOf(pack));
    for (const id of [SATELLITE, SATELLITE_SEA]) {
      const layer = byId(layers, id)!;
      assert.deepEqual(paint(layer)["raster-opacity"], ["interpolate", ["linear"], ["zoom"], from, 1, to, 0], id);
      assert.equal(layer.maxzoom, to, `${id} ends where the fade ends`);
    }
    assert.equal(byId(layers, SATELLITE_SEA)!.minzoom, SEA_MAXZOOM, "the open sea's tiles are drawn out from zoom 8");
    assert.equal(byId(layers, SATELLITE)!.minzoom, undefined);
    // Every ground layer but the background starts with the fade: never drawn under the opaque photos.
    const ground = layers.slice(0, layers.findIndex((layer) => layer.id === SATELLITE_SEA));
    for (const layer of ground) {
      if (layer.id === "background") assert.equal(layer.minzoom, undefined);
      else assert.ok((layer.minzoom ?? 0) >= from, `${layer.id} starts at ${layer.minzoom}`);
    }
    // A layer of its own, deeper start is kept (the streams from 14).
    assert.equal(byId(layers, "water_stream")?.minzoom, 14);
  }
});

test("the ground: the background and the land start as the photos' dark, the water as their sea, then the Light colours", () => {
  const fade = fadeOf(sat10);
  const layers = satelliteStyleLayers(fade);
  const light = streetLayers("light");
  const towards = (from: string, id: string, key: string): unknown =>
    ["interpolate", ["linear"], ["zoom"], 10, from, 11.5, paint(byId(light, id))[key]];
  assert.deepEqual(paint(byId(layers, "background"))["background-color"], towards(PHOTO_GROUND, "background", "background-color"));
  // The land's colour is an expression: the airport outlines (infra.ts) take the colours meant for dark maps.
  assert.deepEqual(paint(byId(layers, "earth"))["fill-color"], towards(PHOTO_GROUND, "earth", "fill-color"));
  assert.deepEqual(paint(byId(layers, "water"))["fill-color"], towards(PHOTO_SEA, "water", "fill-color"));
  assert.equal(PHOTO_SEA, "#324260");
  assert.equal(paint(byId(light, "water"))["fill-color"], "#80deea", "the Light look's water, at the end of the fade");
  // A layer of the ground that ends before the fade starts is left out (made-up layers).
  const madeUp: LayerSpecification[] = [
    { id: "background", type: "background", paint: { "background-color": "#cccccc" } },
    { id: "early", type: "fill", source: SOURCE, "source-layer": "x", maxzoom: 10, paint: { "fill-color": "#111111" } },
    { id: "late", type: "fill", source: SOURCE, "source-layer": "x", minzoom: 12, maxzoom: 14, paint: { "fill-color": "#222222" } },
    { id: "boundaries", type: "line", source: SOURCE, "source-layer": "x", paint: { "line-color": "#adadad" } },
  ];
  const made = satelliteStyleLayers(fade, madeUp);
  assert.deepEqual(made.map((layer) => layer.id), ["background", "late", SATELLITE_SEA, SATELLITE, "boundaries"]);
  assert.equal(byId(made, "late")!.minzoom, 12);
});

test("the names switch in one move halfway through the fade, text and halo together; borders fade smoothly", () => {
  const fade = fadeOf(sat10);
  const layers = satelliteStyleLayers(fade);
  const light = streetLayers("light");
  const at = fade.from + FADE_SPAN / 2;
  assert.equal(at, 10.75);
  for (const id of ["places_country", "places_locality", "places_region", "places_subplace", "earth_label_islands"]) {
    const was = paint(byId(light, id));
    const now = paint(byId(layers, id));
    assert.deepEqual(now["text-color"], ["step", ["zoom"], PHOTO_INK, at, was["text-color"]], id);
    assert.deepEqual(now["text-halo-color"], ["step", ["zoom"], PHOTO_HALO, at, was["text-halo-color"]], id);
  }
  for (const id of ["water_label_ocean", "water_label_lakes"]) {
    assert.deepEqual(paint(byId(layers, id))["text-color"], ["step", ["zoom"], PHOTO_WATER_INK, at,
      paint(byId(light, id))["text-color"]], id);
  }
  // A colour worked out per feature (the points of interest) is left as it is.
  assert.deepEqual(paint(byId(layers, "pois"))["text-color"], paint(byId(light, "pois"))["text-color"]);
  // Never both mid-grey: below the step white on a dark halo, from it the Light look's own.
  assert.equal(PHOTO_INK, "#ffffff");
  assert.equal(PHOTO_HALO, "rgba(0, 0, 0, 0.75)");
  for (const id of ["boundaries_country", "boundaries"]) {
    assert.deepEqual(paint(byId(layers, id))["line-color"], ["interpolate", ["linear"], ["zoom"], 10, PHOTO_BORDER, 11.5,
      paint(byId(light, id))["line-color"]], id);
  }
});

test("the tone: dark on the photos, light from halfway through the fade (when the names switch)", () => {
  const fade = fadeOf(sat10);
  assert.equal(toneAt(5, fade), "dark");
  assert.equal(toneAt(10.74, fade), "dark");
  assert.equal(toneAt(10.75, fade), "light");
  assert.equal(toneAt(12, fade), "light");
  assert.equal(toneAt(9.74, fadeOf(sat9)), "dark");
  assert.equal(toneAt(9.75, fadeOf(sat9)), "light");
});

test("a failed tile of the photos counts towards 'looks damaged'; a tile given up, or another source, does not", () => {
  const tile = { tileID: 1 };
  assert.equal(satelliteTileFailed({ sourceId: SATELLITE, tile, error: { name: "Error" } }), true);
  assert.equal(satelliteTileFailed({ sourceId: SATELLITE_SEA, tile, error: { name: "Error" } }), true);
  assert.equal(satelliteTileFailed({ sourceId: SATELLITE, tile, error: { name: "AbortError" } }), false);
  assert.equal(satelliteTileFailed({ sourceId: SATELLITE }), false, "not a tile");
  assert.equal(satelliteTileFailed({ sourceId: SOURCE, tile, error: { name: "Error" } }), false);
  assert.equal(satelliteTileFailed({ sourceId: "terrain-dem", tile, error: { name: "Error" } }), false);
});
