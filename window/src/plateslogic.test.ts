// Tests of the tectonic plates' plain rules (docs/ARCHITECTURE.md, "Tectonic
// plates (Map library)"): the layers by kind of boundary, the names at low
// zoom, where the plates go in a look's layers, the address and the words.
// Run with "npm test". Every pack here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  NAMES_TO_ZOOM, PLATE_INK, PLATE_LAYERS, plateLayers, platesBefore, platesKeyWords, PLATES_NEED_WORDS, PLATES_OFF_WORDS,
  PLATES_ON_WORDS, PLATES_SOURCE, platesStateWords, platesUrl,
} from "./plateslogic";

test("one layer for each kind of boundary, the trench's teeth and the names, in this order, all of one source", () => {
  const layers = plateLayers();
  assert.deepEqual(layers.map((layer) => layer.id), [...PLATE_LAYERS]);
  for (const layer of layers) assert.equal((layer as { source: string }).source, PLATES_SOURCE);
  const filters = Object.fromEntries(layers.map((layer) => [layer.id, JSON.stringify((layer as { filter: unknown }).filter)]));
  assert.equal(filters["plates-ridge"], '["==",["get","kind"],"ridge"]');
  assert.equal(filters["plates-trench"], '["==",["get","kind"],"trench"]');
  assert.equal(filters["plates-teeth"], '["==",["get","kind"],"trench"]');
  assert.equal(filters["plates-transform"], '["==",["get","kind"],"transform"]');
  assert.equal(filters["plates-convergent"], '["==",["get","kind"],"convergent"]');
  assert.equal(filters["plates-names"], '["==",["get","kind"],"plate"]');
});

test("the line styles tell the kinds apart: solid, dotted, dashed, and teeth on the trench's left", () => {
  const paint = (id: string): Record<string, unknown> =>
    (plateLayers().find((layer) => layer.id === id) as { paint: Record<string, unknown> }).paint;
  assert.equal(paint("plates-ridge")["line-color"], PLATE_INK.ridge);
  assert.equal(paint("plates-ridge")["line-dasharray"], undefined, "a ridge is solid");
  assert.equal(paint("plates-trench")["line-dasharray"], undefined, "a trench is solid");
  assert.deepEqual(paint("plates-transform")["line-dasharray"], [0.1, 2]);
  assert.deepEqual(paint("plates-convergent")["line-dasharray"], [3, 2]);
  const colours = new Set(["ridge", "trench", "transform", "convergent"].map((kind) => paint(`plates-${kind}`)["line-color"]));
  assert.equal(colours.size, 4, "four colours");
  // The teeth: dashes off the line, on its left (a negative offset), where tools/make_plates.py puts the plate on top.
  const offset = paint("plates-teeth")["line-offset"] as unknown[];
  assert.ok(offset.slice(3).filter((one): one is number => typeof one === "number" && one < 0).length >= 2);
});

test("the plates' names are drawn at the low zooms only", () => {
  const names = plateLayers().find((layer) => layer.id === "plates-names");
  assert.ok(names && names.type === "symbol");
  assert.equal(names.maxzoom, NAMES_TO_ZOOM);
  assert.equal(NAMES_TO_ZOOM, 5);
  assert.deepEqual(names.layout?.["text-field"], ["get", "name"]);
  // Always drawn, and never pushing the street map's names away.
  assert.equal(names.layout?.["text-allow-overlap"], true);
  assert.equal(names.layout?.["text-ignore-placement"], true);
});

test("the plates go over the weather and the night side, under every name and the hazards' areas", () => {
  const look = [
    { id: "earth", type: "fill" }, { id: "water", type: "fill" }, { id: "boundaries", type: "line" },
    { id: "water_label_ocean", type: "symbol" }, { id: "places_country", type: "symbol" },
  ];
  assert.equal(platesBefore(look), "water_label_ocean");
  const withWeather = [...look.slice(0, 2), { id: "wxmap", type: "raster" }, { id: "daynight-shade", type: "fill" },
    ...look.slice(2)];
  assert.equal(platesBefore(withWeather), "water_label_ocean");
  const withHazards = [...look.slice(0, 3), { id: "hazard-areas", type: "fill" }, ...look.slice(3)];
  assert.equal(platesBefore(withHazards), "hazard-areas");
  assert.equal(platesBefore([{ id: "earth", type: "fill" }]), undefined, "no names: on top");
});

test("the address is this PC's own, with the file's size; the words of the key and the switch", () => {
  assert.equal(platesUrl("http://127.0.0.1:8765", { file: "plates.geojson", bytes: 338_000 }),
    "http://127.0.0.1:8765/packs/plates.geojson?v=338000");
  assert.equal(platesKeyWords(true, true), PLATES_ON_WORDS);
  assert.equal(platesKeyWords(false, true), PLATES_OFF_WORDS);
  assert.equal(platesKeyWords(false, false), PLATES_OFF_WORDS);
  assert.equal(platesKeyWords(true, false), PLATES_NEED_WORDS);
  assert.equal(platesStateWords(true, false), "Needs the Tectonic plates map: download it in Data → Map library.");
  assert.equal(platesStateWords(true, true), "");
  assert.equal(platesStateWords(false, false), "");
});
