// Tests of the place bar's rules (DESIGN.md 5.1 and 5.3; stage R1). Run with "npm test".
//
// The map's widths here are the real ones at the 13 px unit: 545 (a 1000 window with the side panel open) and
// 1210 (a 1366 window, nothing open, the unit 13.015 px). The weather card's right edge is 243.1 px from the
// map's left (17.5rem wide, 1.2rem from the edge); the map controls are 3.4rem (44.2 px) wide.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BAR, barFit, barSpan, copyWords, pickedName, positionWords } from "./picklogic";

const CONTROLS = 44.2 + 16;
const WXCARD = 243.1 + 8;
const near = (got: number, wanted: number, slack = 0.01): boolean => Math.abs(got - wanted) <= slack;

test("the position in words: two decimals, N or S and E or W, no minus", () => {
  assert.equal(positionWords(48.8566, 2.3522), "48.86 N 2.35 E");
  assert.equal(positionWords(-33.8688, 151.2093), "33.87 S 151.21 E");
  assert.equal(positionWords(40.7128, -74.006), "40.71 N 74.01 W");
  assert.equal(positionWords(-0.001, -0.004), "0.00 N 0.00 E", "a point that rounds to 0 is not south or west");
  assert.equal(positionWords(0, 180), "0.00 N 180.00 E");
});

test("the position to copy: four decimals, with the minus", () => {
  assert.equal(copyWords(48.8566, 2.3522), "48.8566, 2.3522");
  assert.equal(copyWords(-33.86882, -151.20934), "-33.8688, -151.2093");
  assert.equal(copyWords(48.86, 2), "48.8600, 2.0000");
});

test("the name of a point clicked: its country, else At sea, else nothing without the place lists", () => {
  const france = { key: "FR", cc: "FR", name: "France" };
  assert.equal(pickedName(france, true), "France");
  assert.equal(pickedName(france, false), "France");
  assert.equal(pickedName(null, true), "At sea");
  assert.equal(pickedName(null, false), "");
});

test("the design's sizes", () => {
  assert.deepEqual(BAR, { most: 640, least: 256, gap: 8 });
});

test("at 1366 with the weather card: 640 wide, centred between the card and the map controls", () => {
  const scale = 13.015 / 13;
  const got = barSpan({ mapWidth: 1209.8, leftTaken: WXCARD * scale, rightTaken: CONTROLS * scale, scale });
  const span = 1209.8 - WXCARD * scale - CONTROLS * scale;
  assert.equal(got.above, false);
  assert.ok(near(got.width, 640 * scale), `${got.width}`);
  assert.ok(near(got.left, WXCARD * scale + (span - got.width) / 2), `${got.left}`);
  assert.ok(got.left >= WXCARD * scale && got.left + got.width <= 1209.8 - CONTROLS * scale);
});

test("at 1366 without the weather card: centred in the map less the controls, 8 px from the left at the least", () => {
  const got = barSpan({ mapWidth: 1210, leftTaken: 0, rightTaken: CONTROLS, scale: 1 });
  assert.equal(got.above, false);
  assert.equal(got.width, 640);
  assert.ok(near(got.left, 8 + (1210 - 8 - CONTROLS - 640) / 2));
  // A narrow map, no card: the whole span, from 8 px.
  const narrow = barSpan({ mapWidth: 545, leftTaken: 0, rightTaken: CONTROLS, scale: 1 });
  assert.deepEqual({ left: narrow.left, above: narrow.above }, { left: 8, above: false });
  assert.ok(near(narrow.width, 545 - 8 - CONTROLS));
});

test("at 1000 x 560 with the side panel open and the weather card: no room beside it, so above it", () => {
  const got = barSpan({ mapWidth: 545, leftTaken: WXCARD, rightTaken: CONTROLS, scale: 1 });
  // Beside the card the span would be 545 - 251.1 - 60.2 = 233.7, under 256.
  assert.equal(got.above, true);
  assert.equal(got.left, 8);
  assert.ok(near(got.width, 545 - 8 - CONTROLS), `${got.width}`);
  // The side panel closed (an 844 px map): room beside the card.
  const wide = barSpan({ mapWidth: 844, leftTaken: WXCARD, rightTaken: CONTROLS, scale: 1 });
  assert.equal(wide.above, false);
  assert.ok(near(wide.width, 844 - WXCARD - CONTROLS) && near(wide.left, WXCARD));
});

test("above the card the bar keeps clear only of what stands at the right at that height", () => {
  // A race note low at the bottom right (until R3a) narrows the span beside the card; above it, it is not there.
  const got = barSpan({ mapWidth: 545, leftTaken: WXCARD, rightTaken: 300, rightAbove: 0, scale: 1 });
  assert.equal(got.above, true);
  assert.deepEqual({ left: got.left, width: got.width }, { left: 8, width: 545 - 16 }, "8 px at each end at the least");
  // Not given: the same as beside.
  const same = barSpan({ mapWidth: 545, leftTaken: WXCARD, rightTaken: 300, scale: 1 });
  assert.ok(same.above && near(same.width, 545 - 8 - 300));
});

test("the 256 px edge: exactly 256 stays beside, a pixel less goes above", () => {
  const at = (mapWidth: number) => barSpan({ mapWidth, leftTaken: 100, rightTaken: 60, scale: 1 });
  assert.equal(at(416).above, false);
  assert.equal(at(416).width, 256);
  assert.equal(at(415).above, true);
  // A map too narrow for anything: never a negative width.
  assert.equal(barSpan({ mapWidth: 40, leftTaken: 0, rightTaken: 60, scale: 1 }).width, 0);
});

test("the place bar's parts go behind More in order: News here, Weather here, then the position", () => {
  const parts = { news: 80, weather: 100, position: 110 };
  // Room for all: nothing goes.
  assert.deepEqual(barFit({ room: 600, name: 60, kept: 200, parts, scale: 1 }), []);
  // The name counts at most 80 px while a part can still go: 200 + 80 + 290 = 570.
  assert.deepEqual(barFit({ room: 570, name: 300, kept: 200, parts, scale: 1 }), []);
  assert.deepEqual(barFit({ room: 569, name: 300, kept: 200, parts, scale: 1 }), ["news"]);
  assert.deepEqual(barFit({ room: 400, name: 300, kept: 200, parts, scale: 1 }), ["news", "weather"]);
  assert.deepEqual(barFit({ room: 280, name: 300, kept: 200, parts, scale: 1 }), ["news", "weather", "position"]);
  // At the narrowest the card button, More and the cross stay, and the name is cut.
  assert.deepEqual(barFit({ room: 230, name: 300, kept: 204, parts, scale: 1 }), ["news", "weather", "position"]);
  // A short name needs less than 80 px.
  assert.deepEqual(barFit({ room: 520, name: 40, kept: 200, parts, scale: 1 }), ["news"]);
});

test("a part not on the bar is skipped; News here far out always goes behind More", () => {
  assert.deepEqual(barFit({ room: 300, name: 60, kept: 200, parts: { position: 110 }, scale: 1 }), ["position"]);
  assert.deepEqual(barFit({ room: 900, name: 60, kept: 200, parts: { news: 150, weather: 100 }, scale: 1, newsFar: true }), ["news"]);
  assert.deepEqual(barFit({ room: 900, name: 60, kept: 200, parts: { weather: 100 }, scale: 1, newsFar: true }), [],
    "News off: nothing to send behind More");
  // The name's 80 px grow with the scale.
  assert.deepEqual(barFit({ room: 400, name: 300, kept: 200, parts: { weather: 100 }, scale: 1.5 }), ["weather"]);
  assert.deepEqual(barFit({ room: 400, name: 300, kept: 200, parts: { weather: 100 }, scale: 1 }), []);
});
