// Tests of "Busy places on the map": which places get a ring and what of them is kept, the rings' sizes and colours,
// the hover words, how far apart the map's asks are, and the box a busiest place's Watch button offers to Watched
// areas. Run with "npm test". Every place, headline and publisher here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { cleanBusiest } from "./busiestlogic";
import {
  contrastOf, hoverLine, hoverOf, mapPlacesFromRaw, NEWS_SPACING_MS, newsAskWait, OFFER_BUSY_WORDS, offerWords,
  openableOf, RING_LEAST_PX, RING_MOST_PX, ringColours, ringPixels, RINGS_AT_MOST, touchesPole, WATCH_SIDE_LEAST,
  watchActionOf, watchBoxOf, watchRefusedWords,
} from "./busymaplogic";
import type { MapPlace } from "./busymaplogic";
import { checkShape, DEGREES_LEAST, ringOf, SPAN_LAT_MOST, SPAN_LON_MOST } from "./watchedareaslogic";

const HEADLINE = "Made-up headline: harbour pilots walk out";
const PUBLISHER = "Example Shipping Daily";

function raw(key: string, count: number, more: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key, name: `Place ${key}`, kind: "country", count, press: count, official: 0, severity: 2,
    newest: ["n:fake-press:0000000000e1", HEADLINE, PUBLISHER, 1764600000],
    lat: 39.5, lon: 22.0, bbox: [19.4, 37.9, 26.5, 41.7], ...more,
  };
}

function answer(places: Record<string, unknown>[], on = true): Record<string, unknown> {
  return { on, rev: 3, hours: 24, since: 1, lists: "fake", stories: 30, placed: 25, places };
}

/** The places the map keeps of an answer (none when there is none). */
const mapPlacesOf = (raw: unknown): MapPlace[] => mapPlacesFromRaw(raw) ?? [];

const KEYS = ["GR", "FR", "NL", "NO", "FI", "ZA", "DE", "IT", "ES", "PT", "SE", "DK"];

function mapPlace(more: Partial<MapPlace> = {}): MapPlace {
  return { key: "GR", name: "Greece", waters: false, count: 3, severity: 2, lat: 39.5, lon: 22.0,
    bbox: [19.4, 37.9, 26.5, 41.7], ...more };
}

test("the first ten places get rings, in the answer's order, with no headline or publisher kept", () => {
  const places = mapPlacesOf(answer(KEYS.map((key, i) => raw(key, 20 - i))));
  assert.equal(places.length, RINGS_AT_MOST);
  assert.deepEqual(places.map((place) => place.key), KEYS.slice(0, 10));
  for (const place of places) {
    assert.deepEqual(Object.keys(place).sort(), ["bbox", "count", "key", "lat", "lon", "name", "severity", "waters"]);
    const text = JSON.stringify(place);
    assert.ok(!text.includes(HEADLINE) && !text.includes(PUBLISHER) && !text.includes("n:fake-press"));
  }
  assert.equal(places[0]!.waters, false);
  const water = mapPlacesOf(answer([raw("w:kiel-canal", 1, { kind: "waters", name: "Kiel Canal" })]));
  assert.equal(water[0]!.waters, true);
  assert.deepEqual(openableOf(water[0]!), { key: "w:kiel-canal", name: "Kiel Canal", kind: "waters", lat: 39.5,
    lon: 22.0, bbox: [19.4, 37.9, 26.5, 41.7] });
});

test("the map reads only a place's key, name, kind, count, seriousness, point and box: never a headline", () => {
  const sent = answer([raw("GR", 3, { name: "Greece" }), raw("w:kiel-canal", 1, { kind: "waters", name: "Kiel Canal" })]);
  // The same answer the busiest view reads, headline and publisher and all.
  const viewed = cleanBusiest(sent);
  assert.ok(viewed && viewed.places[0]!.newest?.title === HEADLINE && viewed.places[0]!.newest.source === PUBLISHER);
  const places = mapPlacesFromRaw(sent);
  assert.ok(places);
  const text = JSON.stringify(places);
  assert.ok(!text.includes(HEADLINE) && !text.includes(PUBLISHER) && !text.includes("n:fake-press") && !text.includes("newest"));
  assert.deepEqual(places.map((place) => place.key), viewed.places.map((place) => place.key));
  // The getter of `newest` is never called.
  let read = false;
  const watched = raw("FR", 2);
  Object.defineProperty(watched, "newest", { enumerable: true, get: () => { read = true; return null; } });
  assert.equal(mapPlacesFromRaw(answer([watched]))?.length, 1);
  assert.equal(read, false);
});

test("nothing is ringed while the layer is off or without an answer, and a bad place is left out", () => {
  assert.equal(mapPlacesFromRaw(null), null);
  assert.equal(mapPlacesFromRaw("nonsense"), null);
  assert.equal(mapPlacesFromRaw(answer([raw("GR", 3)], false)), null);
  assert.deepEqual(mapPlacesFromRaw(answer([])), []);
  const bad = [raw("GR", 3, { lat: "39" }), raw("NO", 2, { key: "nope" }), raw("NL", 2, { press: 1 }),
    raw("DE", 2, { bbox: [1, 2, 3] }), raw("IT", 2, { severity: 4 }), raw("ES", 2, { kind: "city" }), raw("FR", 2),
    raw("FR", 1)];
  assert.deepEqual(mapPlacesOf(answer(bad)).map((place) => [place.key, place.count]), [["FR", 2]]);
  // As the busiest view reads it.
  assert.deepEqual(cleanBusiest(answer(bad))?.places.map((place) => [place.key, place.count]), [["FR", 2]]);
});

test("a ring grows with the count by the square root, from 14 to 44 pixels times the scale", () => {
  assert.equal(ringPixels(10, 10), RING_MOST_PX);
  assert.equal(ringPixels(0, 10), RING_LEAST_PX);
  assert.equal(ringPixels(10, 10, 1.5), RING_MOST_PX * 1.5);
  // A quarter of the busiest count: half the way (the area follows the count).
  assert.equal(ringPixels(5, 20), RING_LEAST_PX + (RING_MOST_PX - RING_LEAST_PX) / 2);
  let before = 0;
  for (let count = 0; count <= 12; count++) {
    const radius = ringPixels(count, 12);
    assert.ok(radius > before && radius >= RING_LEAST_PX && radius <= RING_MOST_PX);
    before = radius;
  }
  assert.equal(ringPixels(4, 9), ringPixels(4, 9));
  // Never past the busiest, nor below the least.
  assert.equal(ringPixels(30, 10), RING_MOST_PX);
  assert.equal(ringPixels(-1, 10), RING_LEAST_PX);
  assert.equal(ringPixels(1, 0), RING_MOST_PX);
});

test("the tags' words are readable on their own colour on both maps", () => {
  for (const onLight of [false, true]) {
    const colours = ringColours(onLight);
    assert.ok(contrastOf(colours.tag, colours.tagText) >= 4.5, `on ${onLight ? "light" : "dark"}`);
    assert.ok(colours.chosen[3] > colours.line[3]);
    assert.ok(colours.fill[3] < colours.line[3]);
  }
  assert.ok(contrastOf([255, 255, 255], [0, 0, 0]) > 20.9);
  assert.equal(Math.round(contrastOf([10, 10, 10], [10, 10, 10]) * 100) / 100, 1);
});

test("the hover card is told the name, the count and how serious the most serious story is, never a headline", () => {
  const [greece] = mapPlacesOf(answer([raw("GR", 3, { name: "Greece" })]));
  assert.ok(greece);
  assert.equal(hoverLine(greece), "3 stories in the last 24 hours, most serious a warning.");
  const hover = hoverOf(greece, 120, 340);
  assert.deepEqual(hover, { key: "GR", x: 120, y: 340, name: "Greece",
    words: "3 stories in the last 24 hours, most serious a warning." });
  assert.ok(!JSON.stringify(hover).includes(HEADLINE) && !JSON.stringify(hover).includes(PUBLISHER));
  assert.equal(hoverLine(mapPlace({ count: 1, severity: 0 })), "1 story in the last 24 hours, no notice or warning among them.");
  const [malta] = mapPlacesOf(answer([raw("w:sea-off-malta-approximate-area", 1,
    { kind: "waters", name: "Sea off Malta (approximate area)" })]));
  assert.ok(malta);
  assert.equal(hoverOf(malta, 0, 0).name, "Sea off Malta");
});

test("a change of the news asks the engine at once, then not again for 15 seconds", () => {
  assert.equal(NEWS_SPACING_MS, 15000);
  // Never asked: at once.
  assert.equal(newsAskWait(-Infinity, 1000), 0);
  assert.equal(newsAskWait(1000, 1000), 15000);
  assert.equal(newsAskWait(1000, 6000), 10000);
  assert.equal(newsAskWait(1000, 16000), 0);
  assert.equal(newsAskWait(1000, 99000), 0);
});

test("a country's box is offered as it is, rounded outward to 3 places", () => {
  const made = watchBoxOf(mapPlace({ bbox: [19.4, 37.9, 26.5, 41.7] }));
  assert.deepEqual(made, { shape: { box: [19.4, 37.9, 26.5, 41.7] }, cut: false });
  const rounded = watchBoxOf(mapPlace({ lat: 10, lon: 10, bbox: [9.12345, 8.98761, 11.00011, 12.5] }));
  assert.deepEqual(rounded?.shape.box, [9.123, 8.987, 11.001, 12.5]);
  assert.equal(checkShape(ringOf(made!.shape).slice(0, -1)), null);
});

test("a box across the 180 degree line stays across it", () => {
  const made = watchBoxOf(mapPlace({ lat: -17.8, lon: 178.0, bbox: [176.9, -19.2, -178.2, -16.1] }));
  assert.ok(made);
  assert.deepEqual(made.shape.box, [176.9, -19.2, -178.2, -16.1]);
  assert.equal(made.cut, false);
  assert.equal(checkShape(ringOf(made.shape).slice(0, -1)), null);
});

test("a box too wide or too tall is cut to a window round the place's point, inside the box", () => {
  // Russia-like: 27 to 180 degrees east.
  const wide = watchBoxOf(mapPlace({ lat: 61.0, lon: 96.0, bbox: [27.0, 41.0, 180.0, 82.0] }));
  assert.ok(wide && wide.cut);
  const [west, south, east, north] = wide.shape.box;
  assert.ok(east - west <= SPAN_LON_MOST - 0.5 + 0.002 && east - west >= SPAN_LON_MOST - 0.5);
  assert.ok(west <= 96.0 && 96.0 <= east && west >= 27.0 && east <= 180.0);
  assert.deepEqual([south, north], [41, 82]);
  assert.equal(checkShape(ringOf(wide.shape).slice(0, -1)), null);
  // The point near one end: the window stays inside the box.
  const end = watchBoxOf(mapPlace({ lat: 61.0, lon: 170.0, bbox: [27.0, 41.0, 180.0, 82.0] }));
  assert.ok(end && end.shape.box[2] === 180 && end.shape.box[0] >= 30.4);
  // Wider than the limit across the 180 degree line.
  const across = watchBoxOf(mapPlace({ lat: 0.0, lon: -170.0, bbox: [100.0, -10.0, -60.0, 10.0] }));
  assert.ok(across && across.cut);
  const ring = ringOf(across.shape).slice(0, -1);
  assert.equal(checkShape(ring), null);
  const us = ring.map((point) => point[0]);
  assert.ok(Math.max(...us) - Math.min(...us) <= SPAN_LON_MOST);
  assert.ok(across.shape.box[0] > across.shape.box[2], "it still spans the 180 degree line");
  // Too tall: cut round the point's latitude.
  const tall = watchBoxOf(mapPlace({ lat: 10.0, lon: 20.0, bbox: [10.0, -50.0, 30.0, 60.0] }));
  assert.ok(tall && tall.cut);
  assert.ok(tall.shape.box[3] - tall.shape.box[1] <= SPAN_LAT_MOST - 0.5 + 0.002);
  assert.ok(tall.shape.box[1] <= 10 && tall.shape.box[3] >= 10);
});

test("a box that touches a pole is refused, and the button says why in plain words", () => {
  const antarctica = mapPlace({ key: "AQ", name: "Antarctica", lat: -80.0, lon: 0.0, bbox: [-180.0, -90.0, 180.0, -60.5] });
  assert.equal(touchesPole(antarctica.bbox), true);
  assert.equal(watchBoxOf(antarctica), null);
  assert.equal(watchBoxOf(mapPlace({ bbox: [10.0, 70.0, 20.0, 90.0], lat: 80.0, lon: 15.0 })), null);
  assert.deepEqual(watchActionOf(antarctica), { refused:
    "Antarctica reaches a pole, so it cannot be watched as one area. Draw a part of it in Watched areas instead." });
  assert.equal(watchRefusedWords(mapPlace({ name: "United States" }), "large"),
    "The United States is too large to watch as one area. Draw a part of it in Watched areas instead.");
  assert.equal(watchRefusedWords(mapPlace({ name: "Netherlands" }), "small"),
    "The Netherlands is too small to watch as one area. Draw an area round it in Watched areas instead.");
  // A place whose grown box would reach a pole is refused too.
  assert.ok("refused" in watchActionOf(mapPlace({ lat: 89.95, lon: 0, bbox: [-0.001, 89.95, 0.001, 89.99] })));
});

test("a tiny place's box is grown round it, so that it can be watched", () => {
  // Vatican City, as the engine boxes it: 0.008 degrees tall, under the least a watched area may be.
  const vatican = mapPlace({ key: "VA", name: "Vatican City", lat: 41.902, lon: 12.4335, bbox: [12.428, 41.898, 12.439, 41.906] });
  const made = watchBoxOf(vatican);
  assert.ok(made, "Vatican City was refused");
  const [west, south, east, north] = made.shape.box;
  assert.ok(west <= 12.428 && east >= 12.439 && south <= 41.898 && north >= 41.906, JSON.stringify(made.shape.box));
  for (const side of [east - west, north - south]) {
    assert.ok(side >= WATCH_SIDE_LEAST && side <= WATCH_SIDE_LEAST + 0.003 && side >= DEGREES_LEAST, String(side));
  }
  assert.equal(made.cut, false);
  assert.equal(checkShape(ringOf(made.shape).slice(0, -1)), null);
  const action = watchActionOf(vatican);
  assert.ok("offer" in action);
  assert.equal(action.offer.name, "Vatican City");
  assert.equal(action.offer.hint, "The area is the box round Vatican City, so news close by counts too.");
  // A box with no width at all, too.
  const thin = watchBoxOf(mapPlace({ lat: 10, lon: 10, bbox: [10.0, 9.0, 10.0, 11.0] }));
  assert.ok(thin);
  assert.deepEqual(thin.shape.box, [9.9, 9.0, 10.1, 11.0]);
  // Across the 180 degree line.
  const across = watchBoxOf(mapPlace({ lat: 0, lon: 180, bbox: [179.99, -0.01, -179.99, 0.01] }));
  assert.ok(across && across.shape.box[0] > across.shape.box[2]);
  assert.equal(checkShape(ringOf(across.shape).slice(0, -1)), null);
});

test("Watch on a row offers the place's name, box and hint, or says why it cannot", () => {
  const greece = watchActionOf(mapPlace());
  assert.deepEqual(greece, { offer: { name: "Greece", shape: { box: [19.4, 37.9, 26.5, 41.7] },
    hint: "The area is the box round Greece, so news close by counts too." } });
  const sea = watchActionOf(mapPlace({ name: "Sea off Malta (approximate area)", waters: true, lat: 36.0, lon: 14.5,
    bbox: [12.6458, 34.5, 16.3542, 37.5] }));
  assert.ok("offer" in sea);
  assert.equal(sea.offer.name, "Sea off Malta");
  assert.equal(sea.offer.hint, "Only the waters near its point are watched. To watch the whole sea, draw a larger area.");
  const pole = watchActionOf(mapPlace({ name: "Svalbard", lat: 78, lon: 16, bbox: [10.0, 74.0, 34.0, 90.0] }));
  assert.ok("refused" in pole && !("offer" in pole));
  assert.match(pole.refused, /^Svalbard reaches a pole/);
  assert.ok(OFFER_BUSY_WORDS.endsWith("."));
});

test("the naming step says what the box holds: a country's surroundings, or a sea's waters near its point only", () => {
  assert.equal(offerWords(mapPlace({ name: "Greece" }), false),
    "The area is the box round Greece, so news close by counts too.");
  assert.equal(offerWords(mapPlace({ name: "Netherlands" }), true),
    "The area is the box round the Netherlands, so news close by counts too. Only its middle part fits.");
  const sea = offerWords(mapPlace({ name: "Sea off Malta (approximate area)", waters: true }), false);
  assert.equal(sea, "Only the waters near its point are watched. To watch the whole sea, draw a larger area.");
  // A water's box (about 1.5 degrees either side of its point) is offered as it is.
  const water = watchBoxOf(mapPlace({ waters: true, lat: 36.0, lon: 14.5, bbox: [12.6458, 34.5, 16.3542, 37.5] }));
  assert.deepEqual(water, { shape: { box: [12.645, 34.5, 16.355, 37.5] }, cut: false });
  for (const words of [sea, offerWords(mapPlace(), true), watchRefusedWords(mapPlace(), "large"),
    watchRefusedWords(mapPlace(), "small"), watchRefusedWords(mapPlace(), "pole")]) {
    assert.ok(words.endsWith("."));
  }
});
