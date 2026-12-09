// Tests of the countries' reckoning (docs/ARCHITECTURE.md, "Countries"): the
// checking of what arrives (hostile input too), the country at a point (each
// part's box first, holes, the 180 degree line, world copies), the outline
// without Natural Earth's cuts along the 180 degree line and the pole, the
// colours of a look, where the layers lie, what the pointer means, and the
// Settings line's words. Run with "npm test". Every shape here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanCountries, clickChooses, countriesBefore, countriesKeyWords, countriesWords, countryAt, countryHeard, countryInk,
  countryLayers, doubleTakesBack, indexCountries, isCut, needsLists, outlineCollection, outlineLines, paintOf, pointerMeans, polygonOf,
} from "./countrylogic";
import type { CountryShape } from "./protocol";
import { wxBeforeLayer } from "./wxlogic";

/** A ring round a box, flat, closed. */
const box = (west: number, south: number, east: number, north: number): number[] =>
  [west, south, east, south, east, north, west, north, west, south];

const shape = (key: string, parts: number[][][], over: Partial<CountryShape> = {}): CountryShape => ({
  key, cc: key.length === 2 ? key : null, name: `Land ${key}`, label: [parts[0]![0]![0]!, parts[0]![0]![1]!],
  wikidata: null, parts, ...over,
});

// Made up: a land cut at the 180 degree line (as Natural Earth cuts Russia and Fiji), a land with a hole and
// the land in the hole, islands on both sides of the line, and a land down to the pole.
const SHAPES: CountryShape[] = [
  shape("RU", [[box(32, 50, 180, 75)], [box(-180, 64, -169.5, 69)]]),
  shape("ZA", [[box(16.5, -34.8, 32.9, -22.1), box(27, -30.7, 29.5, -28.6)]]),
  shape("LS", [[box(27, -30.7, 29.5, -28.6)]]),
  shape("KI", [[box(172.8, 1.3, 173.2, 1.6)], [box(-157.6, 1.7, -157.1, 2.1)]]),
  shape("FJ", [[box(177, -19, 180, -16)], [box(-180, -18, -178.5, -16)]]),
  shape("A3:SOL", [[box(43, 8, 48.9, 11.5)]]),
  shape("AQ", [[[-180, -84.7, -60, -63, 90, -66, 180, -71, 180, -90, 0, -90, -180, -90, -180, -84.7]]]),
];

test("what arrives is checked: hostile and broken parts are left out, nothing is trusted", () => {
  assert.equal(cleanCountries(null), null);
  assert.equal(cleanCountries({ lists: "full" }), null);
  assert.equal(cleanCountries({ lists: "elsewhere", countries: [] }), null);
  const answer = cleanCountries({
    lists: "full",
    countries: [
      { key: "FR", cc: "FR", name: "  France \n", label: [2.5, 46.7], wikidata: "Q142", parts: [[box(-4.8, 42.3, 8.2, 50.7)]] },
      // The same key again: the first one counts.
      { key: "FR", cc: "FR", name: "Again", label: [0, 0], parts: [[box(0, 0, 1, 1)]] },
      // A key that is no key, markup for a name, a label off the earth, no parts, a ring off the earth.
      { key: "<b>", cc: "XX", name: "Bad", label: [0, 0], parts: [[box(0, 0, 1, 1)]] },
      { key: "QA", name: "", label: [0, 0], parts: [[box(0, 0, 1, 1)]] },
      { key: "QB", name: "Off", label: [200, 0], parts: [[box(0, 0, 1, 1)]] },
      { key: "QC", name: "Nothing", label: [0, 0], parts: [] },
      { key: "QD", name: "Far", label: [0, 0], parts: [[box(170, 0, 190, 1)]] },
      // An odd number of figures, a hole that is broken (the part stays without it), text for a number.
      { key: "QE", name: "Odd", label: [0, 0], parts: [[[0, 0, 1, 0, 1, 1, 0]]] },
      { key: "ZA", cc: "za", name: "South Africa", label: [24, -29], wikidata: "javascript:1",
        parts: [[box(16.5, -34.8, 32.9, -22.1), [1, 2, 3]], [["1", "2", "3", "4", "5", "6", "7", "8"]]] },
      { key: "A3:SOL", cc: null, name: "<img src=x onerror=alert(1)>", label: [46, 9.5], parts: [[box(43, 8, 48.9, 11.5)]] },
      "rubbish", null, 7,
    ],
  });
  assert.ok(answer);
  assert.equal(answer.lists, "full");
  assert.deepEqual(answer.countries.map((one) => one.key), ["FR", "ZA", "A3:SOL"]);
  assert.equal(answer.countries[0]!.name, "France");
  assert.equal(answer.countries[0]!.wikidata, "Q142");
  // A lower-case code is no code; a Wikidata id that is not one is dropped; the broken hole and part are left out.
  assert.equal(answer.countries[1]!.cc, null);
  assert.equal(answer.countries[1]!.wikidata, null);
  assert.equal(answer.countries[1]!.parts.length, 1);
  assert.equal(answer.countries[1]!.parts[0]!.length, 1);
  // A name is only ever text: it is drawn as letters on the map, never read as markup.
  assert.equal(answer.countries[2]!.name, "<img src=x onerror=alert(1)>");
  for (const lists of ["fake", "none", "missing", "broken"]) {
    assert.equal(cleanCountries({ lists, countries: [] })?.lists, lists);
  }
});

test("the country at a point: holes, the 180 degree line, world copies, the sea", () => {
  const index = indexCountries(SHAPES);
  const at = (lon: number, lat: number): string | null => {
    const found = countryAt(index, lon, lat);
    return found < 0 ? null : index.countries[found]!.key;
  };
  assert.equal(at(100, 60), "RU");
  // Both sides of the 180 degree line.
  assert.equal(at(179.9, 66), "RU");
  assert.equal(at(-179.9, 66), "RU");
  assert.equal(at(-170, 66), "RU");
  assert.equal(at(-169, 66), null);
  // A world copy of the flat map, east and west.
  assert.equal(at(-179.9 + 360, 66), "RU");
  assert.equal(at(100 - 720, 60), "RU");
  assert.equal(at(178 + 360, -17), "FJ");
  // The hole is not South Africa: the land in it is.
  assert.equal(at(20, -30), "ZA");
  assert.equal(at(28, -29.5), "LS");
  // Islands on both sides of the line, and the sea between.
  assert.equal(at(173, 1.45), "KI");
  assert.equal(at(-157.4, 1.9), "KI");
  assert.equal(at(-165, 1.9), null);
  assert.equal(at(-179, -17), "FJ");
  assert.equal(at(178, -17.5), "FJ");
  // A place with no two-letter code.
  assert.equal(at(46, 9.5), "A3:SOL");
  // Down to the pole.
  assert.equal(at(0, -85), "AQ");
  assert.equal(at(0, -60), null);
  // Nothing at all.
  assert.equal(at(0, 0), null);
  assert.equal(at(Number.NaN, 0), null);
  assert.equal(at(0, Number.POSITIVE_INFINITY), null);
});

test("the shapes are packed once: one part per polygon, every ring, every point; the boxes", () => {
  const index = indexCountries(SHAPES);
  assert.equal(index.countries.length, SHAPES.length);
  assert.equal(index.partCountry.length, 10);
  assert.equal(index.partRings.length, 11);
  assert.equal(index.ringStart.length, 12);
  assert.equal(index.coords.length, SHAPES.flatMap((one) => one.parts.flat(2)).length);
  // Russia's second part, west of the line: its box does not wrap.
  assert.deepEqual([...index.partBox.slice(4, 8)], [-180, 64, -169.5, 69]);
  assert.deepEqual(Object.keys(index.countries[0]!).sort(), ["cc", "key", "label", "name"]);
});

test("the cuts along the 180 degree line and the pole are no border: they are left out of the outline", () => {
  assert.ok(isCut(180, 50, 180, 75));
  assert.ok(isCut(-180, 64, -180, 69));
  assert.ok(isCut(180, -90, -180, -90));
  assert.ok(isCut(0, -90, 90, -90));
  assert.ok(!isCut(179.9, 50, 180, 50));
  // A seam point a hair off the line (Natural Earth's Fiji has 179.999219, 179.999 once rounded) is on it.
  assert.ok(isCut(180, -16.153, 179.999, -16.169));
  assert.ok(isCut(-179.999, -16.2, -180, -16.6));
  assert.ok(!isCut(179.998, -16.2, 180, -16.6));
  assert.ok(!isCut(32, 50, 32, 75));
  // A ring with no cut: drawn whole.
  assert.deepEqual(outlineLines(box(0, 0, 1, 1)), [[[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]]]);
  // Russia's part east of the cut (its east edge is on the line): one line, round the corner where the ring starts.
  assert.deepEqual(outlineLines(box(32, 50, 180, 75)), [[[180, 75], [32, 75], [32, 50], [180, 50]]]);
  // West of the line: the same, the other way round.
  assert.deepEqual(outlineLines(box(-180, 64, -169.5, 69)), [[[-180, 64], [-169.5, 64], [-169.5, 69], [-180, 69]]]);
  // Down to the pole: only the coast is left (the edges along the line and the pole are cut).
  assert.deepEqual(outlineLines(SHAPES[6]!.parts[0]![0]!),
    [[[-180, -84.7], [-60, -63], [90, -66], [180, -71]]]);
  // Fiji's seam as it comes, with points at 179.999 beside 180: no line along it, the coast whole.
  const fiji = [179.5, -16.1, 180, -16.153, 179.999, -16.169, 180, -16.786, 179.999, -16.859, 180, -16.963, 179.5, -17, 179.5, -16.1];
  assert.deepEqual(outlineLines(fiji), [[[180, -16.963], [179.5, -17], [179.5, -16.1], [180, -16.153]]]);
  // A ring that is cut twice gives two lines.
  const twice = [180, 0, 180, 5, 170, 5, 170, 10, 180, 10, 180, 15, 160, 15, 160, 0, 180, 0];
  assert.deepEqual(outlineLines(twice), [[[180, 5], [170, 5], [170, 10], [180, 10]], [[180, 15], [160, 15], [160, 0], [180, 0]]]);
  // The source: one MultiLineString per country, keyed, no line through the 180 degree line.
  const outlines = outlineCollection(SHAPES);
  assert.equal(outlines.features.length, SHAPES.length);
  assert.deepEqual(outlines.features[0]!.properties, { key: "RU" });
  for (const feature of outlines.features) {
    const lines = (feature.geometry as GeoJSON.MultiLineString).coordinates;
    for (const line of lines) {
      for (let i = 1; i < line.length; i++) {
        assert.ok(!isCut(line[i - 1]![0]!, line[i - 1]![1]!, line[i]![0]!, line[i]![1]!), `${String(feature.properties?.key)} keeps a cut`);
      }
    }
  }
});

test("a country's polygons for the map: every part, its holes, as [lon, lat] pairs", () => {
  const polygon = polygonOf(SHAPES[1]!);
  assert.equal(polygon.type, "MultiPolygon");
  assert.equal(polygon.coordinates.length, 1);
  assert.equal(polygon.coordinates[0]!.length, 2);
  assert.deepEqual(polygon.coordinates[0]![1]![0], [27, -30.7]);
  assert.equal(polygonOf(SHAPES[0]!).coordinates.length, 2);
});

test("the colours follow the look: its own border colour made stronger, amber for the chosen country", () => {
  // A dark look (Operations): lighter than its border; the pale fill under the pointer, the amber of the selection ring.
  const ops = countryInk("#10161d", "#2f4358", true);
  assert.equal(ops.line, "#788592");
  assert.equal(ops.hover, "#d6e8ff");
  assert.equal(ops.chosen, "#ffb84d");
  // A light look: darker than its border; a deep fill, the deepened amber.
  const light = countryInk("#e2dfda", "#adadad", true);
  assert.equal(light.line, "#797979");
  assert.equal(light.hover, "#123a66");
  assert.equal(light.chosen, "#964e00");
  // No map installed (no land, no borders): a steel blue, a little stronger, as the only borders drawn.
  const none = countryInk(undefined, undefined, false);
  assert.equal(none.line, "#94a7b9");
  assert.ok(none.lineOpacity > ops.lineOpacity);
  // A colour that is an expression, not a plain colour, is not taken.
  assert.equal(countryInk(["get", "x"], ["get", "y"], true).line, "#94a7b9");
  // Read from the style as built.
  const layers = [{ id: "earth", type: "fill", source: "basemap", paint: { "fill-color": "#e2dfda" } }] as never;
  assert.equal(paintOf(layers, "earth", "fill-color"), "#e2dfda");
  assert.equal(paintOf(layers, "boundaries_country", "line-color"), undefined);
});

test("the layers: the fill, every outline, the chosen edge; fainter close in only where the map has its own borders", () => {
  const ink = countryInk("#10161d", "#2f4358", true);
  const [fill, line, chosen] = countryLayers(ink, true) as unknown as { id: string; source: string; paint: Record<string, unknown> }[];
  assert.deepEqual([fill!.id, line!.id, chosen!.id], ["countries-fill", "countries-line", "countries-chosen"]);
  assert.deepEqual([fill!.source, line!.source, chosen!.source], ["countries-marks", "countries-outlines", "countries-marks"]);
  assert.ok(Array.isArray(line!.paint["line-opacity"]), "no fading with the map's own borders");
  const [, alone] = countryLayers(countryInk(undefined, undefined, false), false) as unknown as { paint: Record<string, unknown> }[];
  assert.equal(typeof alone!.paint["line-opacity"], "number");
  // The country under the pointer is only barely tinted; the chosen one stays clearly marked.
  assert.deepEqual(fill!.paint["fill-opacity"], ["match", ["get", "role"], "chosen", 0.22, 0.05]);
});

test("where the countries lie: above the weather and the night, under the warnings, airports, borders and names", () => {
  const style = [
    { id: "earth", type: "fill" }, { id: "daynight-shade", type: "raster" }, { id: "wxmap", type: "raster" },
    { id: "hazard-areas-fill", type: "fill" }, { id: "infra-aerodrome-fill", type: "fill" },
    { id: "boundaries_country", type: "line" }, { id: "places_country", type: "symbol" },
  ];
  assert.equal(countriesBefore(style), "hazard-areas-fill");
  assert.equal(countriesBefore(style.filter((one) => !/^hazard/.test(one.id))), "infra-aerodrome-fill");
  assert.equal(countriesBefore(style.filter((one) => !/^(hazard|infra)/.test(one.id))), "boundaries_country");
  assert.equal(countriesBefore([{ id: "background", type: "background" }]), undefined);
  // The night side added after the airport outlines (switched on while the countries were off): above it all the same.
  assert.equal(countriesBefore([{ id: "earth", type: "fill" }, { id: "infra-aerodrome-fill", type: "fill" },
    { id: "daynight-shade", type: "raster" }, { id: "daynight-lights", type: "circle" }, { id: "wxmap", type: "raster" },
    { id: "boundaries", type: "line" }]), "boundaries");
  // The weather colours (and so the night side) go under the countries when these are there.
  assert.equal(wxBeforeLayer([{ id: "earth", type: "fill" }, { id: "countries-fill", type: "fill" },
    { id: "countries-line", type: "line" }, { id: "boundaries", type: "line" }]), "countries-fill");
});

test("what the pointer means: a ship or plane first, then anything else drawn, the country only on bare map", () => {
  assert.equal(pointerMeans({ fleet: true, underlay: false, picked: true }, 10, 10), "fleet");
  assert.equal(pointerMeans({ fleet: false, underlay: true, picked: true }, 10, 10), "underlay");
  assert.equal(pointerMeans({ fleet: false, underlay: false, picked: false }, 10, 10), "ground");
  // Something picked that nobody owns, or the pointer gone from the map (deck.gl says -1): nothing.
  assert.equal(pointerMeans({ fleet: false, underlay: false, picked: true }, 10, 10), "nothing");
  assert.equal(pointerMeans({ fleet: false, underlay: false, picked: false }, -1, -1), "nothing");
  // A click chooses another country; the chosen one again, or the sea, changes nothing.
  assert.ok(clickChooses(null, "FR"));
  assert.ok(clickChooses("FR", "NO"));
  assert.ok(!clickChooses("FR", "FR"));
  assert.ok(!clickChooses("FR", null));
  assert.ok(!clickChooses(null, null));
  // A slow double-click: its first click (the 4th on bare map) chose France already; its second (the 5th) takes it back.
  const choice = { click: 4, key: "FR", before: { key: "NO" } };
  assert.ok(doubleTakesBack(choice, 5, "FR"));
  // Not when the choice was made by an earlier click, or France is no longer the one chosen, or nothing was chosen.
  assert.ok(!doubleTakesBack(choice, 6, "FR"));
  assert.ok(!doubleTakesBack(choice, 5, null));
  assert.ok(!doubleTakesBack(choice, 5, "NO"));
  assert.ok(!doubleTakesBack(null, 5, "FR"));
});

test("what a screen reader hears, and the map's line for the key Y", () => {
  assert.equal(countryHeard({ name: "Norway" }, null), "Norway chosen. Esc lets it go.");
  assert.equal(countryHeard({ name: "Finland" }, { name: "Norway" }), "Finland chosen. Esc lets it go.");
  assert.equal(countryHeard(null, { name: "Norway" }), "Norway let go.");
  assert.equal(countryHeard(null, null), "");
  assert.equal(countriesKeyWords(true), "Country outlines on. Key Y switches them off.");
  assert.equal(countriesKeyWords(false), "Country outlines off.");
});

test("the Settings line: how many, or why none and where to get them", () => {
  assert.equal(countriesWords("off", 0), "");
  assert.equal(countriesWords("full", 240), "240 countries and territories, from Natural Earth (public domain).");
  assert.equal(countriesWords("fake", 18), "18 made-up countries (test data).");
  assert.match(countriesWords("none", 0), /^Needs the place lists: .*Settings, Data, Place lists\.$/);
  assert.match(countriesWords("missing", 0), /no country outlines/);
  assert.match(countriesWords("broken", 0), /could not be read/);
  assert.match(countriesWords("loading", 0), /Reading/);
  assert.match(countriesWords("failed", 0), /again/);
  assert.deepEqual(["off", "loading", "full", "fake", "none", "missing", "broken", "failed"].filter((one) => needsLists(one as never)),
    ["none", "missing", "broken"]);
});
