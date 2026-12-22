// Watched areas: the words, the checks of the engine's answers and the maths of a drawn shape
// (watchedareaslogic.ts). The 180 degree cases are the engine's own (tests/engine/test_watched_areas.py). Run with
// "npm test". Every name and word here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AREAS_MOST, awayWords, bboxOf, boxFromCorners, BUTTONS, checkShape, cleanAreaItems, cleanAreaName, cleanShape,
  cleanWatched, closeLoop, containsRing, crosses, densify, drawnWords, FAILED_WORDS, fitBoundsOf, labelPoint, madeOf,
  LOOKING_WORDS, mapAreaOf, NO_ENGINE_WORDS, newWords, refusedWords, ringOf, SENTENCES, shoelace, simplifyLoop,
  STOPPED_WORDS, TOO_LARGE_WORDS, turnsOf, unwrapLons, wireRing, wrapLon, yesLabel,
} from "./watchedareaslogic";
import type { LonLat, StrokePoint } from "./watchedareaslogic";

const CONCAVE_FIJI: LonLat[] = [[175, -24], [188, -24], [188, -12], [179, -12], [179, -20], [175, -20]];

function row(id: string, title = "Made-up headline"): Record<string, unknown> {
  return { id, kind: "press", title, source: "Example Daily", source_id: "fake-press", also: [], published: 1000,
    tags: ["port"], severity: 1, lat: null, lon: null, place: null, located: null, ping: false,
    link_site: "news.example.com", link: "https://news.example.com/story", read: false, symbol: "other" };
}

function area(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { id, name: "Made-up port", shape: { box: [3.5, 51, 5.5, 52.5] }, bbox: [3.5, 51, 5.5, 52.5],
    created: 1, last_looked: 2, new: 1, held: 3, ...extra };
}

test("names are cleaned by the engine's rule", () => {
  assert.equal(cleanAreaName("  Port\u202e of\tRotterdam\n"), "Port of Rotterdam");
  assert.equal(cleanAreaName("a\u0000b\u200bc"), "a b c");
  assert.equal(cleanAreaName(""), "");
  assert.equal(cleanAreaName("x".repeat(60)), "x".repeat(60));
  assert.equal(cleanAreaName("x".repeat(61)), "");
  assert.equal(cleanAreaName(42), "");
});

test("a box from two corners, across the 180 degree line too", () => {
  assert.deepEqual(boxFromCorners({ u: 3.6, lat: 52.4 }, { u: 5.4, lat: 51.1 }), { box: [3.6, 51.1, 5.4, 52.4], why: null });
  assert.deepEqual(boxFromCorners({ u: 175, lat: -10 }, { u: 185, lat: -20 }), { box: [175, -20, -175, -10], why: null });
  assert.deepEqual(boxFromCorners({ u: 185, lat: -20 }, { u: 175, lat: -10 }), { box: [175, -20, -175, -10], why: null });
  assert.deepEqual(boxFromCorners({ u: 1.23456, lat: 2.00049 }, { u: 3, lat: 4 }).box, [1.235, 2, 3, 4]);
  assert.equal(boxFromCorners({ u: 0, lat: 0 }, { u: 160, lat: 10 }).why, "large");
  assert.equal(boxFromCorners({ u: 0, lat: 0 }, { u: 0.001, lat: 10 }).why, "small");
  assert.deepEqual(boxFromCorners({ u: 180, lat: 0 }, { u: 185, lat: 1 }).box, [-180, 0, -175, 1]);
});

test("longitudes made continuous, and a box across 180 as a closed ring", () => {
  assert.equal(wrapLon(180), -180);
  assert.equal(wrapLon(-190), 170);
  assert.deepEqual(unwrapLons([175, -175, -170, 179]), [175, 185, 190, 179]);
  const ring = ringOf({ box: [175, -20, -175, -10] });
  assert.equal(ring.length, 5);
  assert.deepEqual(ring[0], ring[4]);
  assert.deepEqual(ring.map((point) => point[0]), [175, 185, 185, 175, 175]);
  // Drawn from 175 to 185: MapLibre draws it across the line.
  const far = ringOf({ ring: [[178, 0], [-178, 0], [-178, 2], [178, 2]] });
  assert.deepEqual(far.map((point) => point[0]), [178, 182, 182, 178, 178]);
  // A middle past 180: drawn a world to the west, so that its middle stays within -180 to 180.
  const east = ringOf({ ring: [[178, 0], [-170, 0], [-170, 2], [178, 2]] });
  assert.deepEqual(east.map((point) => point[0]), [-182, -170, -170, -182, -182]);
});

test("inside a concave ring by the 180 degree line, the engine's cases", () => {
  assert.ok(containsRing(CONCAVE_FIJI, -175.2, -21.14));
  assert.ok(containsRing(CONCAVE_FIJI, -179.9, -22));
  assert.ok(!containsRing(CONCAVE_FIJI, 177.42, -17.8));
  assert.ok(!containsRing(CONCAVE_FIJI, 0, 0));
  assert.ok(!containsRing(CONCAVE_FIJI, -171.9, -18));
  assert.ok(containsRing(CONCAVE_FIJI, 180, -24));
  assert.deepEqual(bboxOf(CONCAVE_FIJI), [175, -24, -172, -12]);
});

test("crossings and the checks of a shape", () => {
  assert.ok(crosses([[0, 0], [1, 1], [1, 0], [0, 1]]));
  assert.ok(!crosses([[0, 0], [1, 0], [1, 1], [0, 1]]));
  assert.ok(!crosses([[178, 0], [182, 0], [182, 2], [178, 2]]));
  assert.equal(checkShape([[0, 0], [1, 1], [1, 0], [0, 1]]), "crossing");
  assert.equal(checkShape([[0, 0], [0.001, 0], [0.001, 0.001], [0, 0.001]]), "small");
  assert.equal(checkShape([[0, 0], [160, 0], [160, 1], [0, 1]]), "large");
  assert.equal(checkShape([[0, 80], [90, 80], [180, 80], [270, 80]]), "pole");
  assert.equal(turnsOf([[0, 80], [90, 80], [180, 80], [270, 80]]), 1);
  assert.equal(checkShape(CONCAVE_FIJI), null);
  assert.equal(checkShape([[0, 0], [1, 0], [1, 1]]), "small");
});

/** A circle of points on the screen (pixels) and on the earth (1 pixel = 0.01 degree), round (cx, cy). */
function circle(count: number, radius = 100, cx = 500, cy = 400, turns = 1): StrokePoint[] {
  return Array.from({ length: count }, (_, i) => {
    const angle = (i / count) * 2 * Math.PI * turns;
    const x = cx + radius * Math.cos(angle), y = cy + radius * Math.sin(angle);
    return { x, y, u: 175 + x / 100, lat: -y / 100 };
  });
}

test("a stroke that runs over its start is trimmed, and simplified to at most 200 points", () => {
  // 40 points round, then the end runs over the start (across its first step) and on for about 10 pixels.
  const at = (angle: number, radius: number): StrokePoint => {
    const x = 500 + radius * Math.cos(angle), y = 400 + radius * Math.sin(angle);
    return { x, y, u: 175 + x / 100, lat: -y / 100 };
  };
  const stroke = [...circle(40).slice(0, 39), at(2 * Math.PI * 39.6 / 40, 96), at(2 * Math.PI + 0.08, 104),
    at(2 * Math.PI + 0.2, 107)];
  const loop = closeLoop(stroke);
  assert.ok(loop.length < stroke.length && loop.length >= 38, String(loop.length));
  assert.ok(!crosses(loop.map((point) => [point.u, point.lat] as LonLat)));
  const ring = simplifyLoop(loop)!;
  assert.ok(ring && ring.length >= 4 && checkShape(ring) === null);

  const big = circle(3000, 200);
  const simple = simplifyLoop(big)!;
  assert.ok(simple.length <= 200 && simple.length >= 4, String(simple.length));
  const full = Math.abs(shoelace(big.map((point) => [point.u, point.lat] as LonLat)));
  assert.ok(Math.abs(Math.abs(shoelace(simple)) - full) / full < 0.05);
  assert.equal(simplifyLoop(circle(3, 10)), null);
  // As the engine takes it: wrapped, 4 places.
  const wired = wireRing([[180.12345, 1], [185, 1], [185, 2], [180, 2]]);
  assert.deepEqual(wired, [[-179.8765, 1], [-175, 1], [-175, 2], [-180, 2]]);
});

test("a label lies inside a C shape, its longitude within -180 to 180", () => {
  const shape: LonLat[] = [[0, 0], [10, 0], [10, 2], [2, 2], [2, 8], [10, 8], [10, 10], [0, 10], [0, 0]];
  const [lon, lat] = labelPoint(shape);
  assert.ok(containsRing(shape.slice(0, -1), lon, lat), `${lon} ${lat}`);
  const fiji = labelPoint(ringOf({ ring: [[178, -20], [-176, -20], [-176, -14], [178, -14]] }));
  assert.ok(fiji[0] >= -180 && fiji[0] < 180);
  assert.ok(Math.abs(fiji[0] - -179) < 0.01, String(fiji[0]));
});

test("the map fits a box across 180, kept off the poles", () => {
  assert.deepEqual(fitBoundsOf([170, -26, -170, -10]), [[170, -26], [190, -10]]);
  assert.deepEqual(fitBoundsOf([0, -90, 10, 90]), [[0, -85], [10, 85]]);
  assert.equal(densify([[0, 0], [3, 0]]).length, 4);
});

test("the engine's lists are checked, and never keep an address", () => {
  const list = cleanWatched({ on: true, waiting: false, most: 20, now: 5,
    areas: [area("a:0123456789ab"), area("a:0123456789ab"), area("b:0123456789ab"), area("a:0123456789ac", { new: -1 }),
      area("a:0123456789ad", { shape: { box: [1, 2] } }), area("a:0123456789ae", { name: " \u202e Made\u0000up " }),
      area("a:0123456789af", { name: "" })] })!;
  assert.deepEqual(list.areas.map((one) => one.id), ["a:0123456789ab", "a:0123456789ae"]);
  assert.equal(list.areas[1]!.name, "Made up");
  assert.equal(cleanWatched({ on: true, areas: "no", now: 1 }), null);
  const many = cleanWatched({ on: true, now: 1, areas: Array.from({ length: 30 }, (_, i) => area(`a:${i.toString(16).padStart(12, "0")}`)) })!;
  assert.equal(many.areas.length, AREAS_MOST);
  // "Still looking": only a true true is taken.
  assert.equal(list.looking, false);
  assert.equal(cleanWatched({ on: true, looking: true, now: 1, areas: [] })!.looking, true);
  assert.equal(cleanWatched({ on: true, looking: "yes", now: 1, areas: [] })!.looking, false);

  const items = cleanAreaItems({ on: true, waiting: true, now: 9, area: area("a:0123456789ab"),
    new: [row("n:fake-press:0000000000a1"), row("n:fake-press:0000000000a1"), { id: "nope" }],
    earlier: Array.from({ length: 150 }, (_, i) => row(`n:fake-press:${i.toString(16).padStart(12, "0")}`)),
    new_total: 1, earlier_total: 150 })!;
  assert.equal(items.fresh.length, 1);
  assert.equal(items.earlier.length, 100);
  assert.equal(items.earlierTotal, 150);
  assert.equal(items.looking, false);
  assert.equal(cleanAreaItems({ on: true, looking: true, now: 1, area: area("a:0123456789ab") })!.looking, true);
  assert.ok(!JSON.stringify(items).includes("https://"));
  assert.ok(!("link" in items.fresh[0]!));
  assert.equal(cleanAreaItems({ on: true, now: 1, area: { id: "x" } }), null);
  assert.equal(madeOf({ made: "a:0123456789ab" }), "a:0123456789ab");
  assert.equal(madeOf({ made: "../x" }), null);
  assert.deepEqual(cleanShape({ ring: [[0, 0], [1, 0], [1, 1], [0, 1]] }), { ring: [[0, 0], [1, 0], [1, 1], [0, 1]] });
  assert.equal(cleanShape({ box: [0, 0, 1, 1], ring: [] }), null);
  assert.equal(cleanShape({ ring: [[0, 0], [1, 0], [1, 400]] }), null);
});

test("an area for the map: its ring closed and its label within one world", () => {
  const drawn = mapAreaOf({ id: "a:0123456789ab", name: "Made-up waters", shape: { box: [170, -26, -170, -10] } });
  assert.deepEqual(drawn.ring[0], drawn.ring[drawn.ring.length - 1]);
  assert.ok(drawn.label[0] >= -180 && drawn.label[0] < 180);
});

test("the words, singular and plural; sentences end with a full stop, buttons do not", () => {
  assert.equal(newWords(0), "No new items");
  assert.equal(newWords(1), "1 new item");
  assert.equal(newWords(4), "4 new items");
  assert.equal(awayWords(1, 1), "While you were away: 1 new item in 1 area.");
  assert.equal(awayWords(4, 2), "While you were away: 4 new items in 2 areas.");
  assert.equal(LOOKING_WORDS, "Still looking for news in this area.");
  assert.ok((SENTENCES as readonly string[]).includes(LOOKING_WORDS));
  assert.equal(yesLabel("Made-up port"), "Yes, remove Made-up port");
  for (const sentence of SENTENCES) assert.ok(sentence.endsWith("."), sentence);
  for (const words of BUTTONS) assert.ok(!words.endsWith("."), words);
  assert.equal(refusedWords(null, null), NO_ENGINE_WORDS);
  assert.equal(refusedWords(null, 500), FAILED_WORDS);
  assert.equal(refusedWords("Give the area a name.", 400), "Give the area a name.");
  assert.equal(drawnWords("large"), TOO_LARGE_WORDS);
  assert.equal(drawnWords("escape"), STOPPED_WORDS);
});
