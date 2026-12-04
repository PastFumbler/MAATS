// Tests of the news symbols' plain parts ("News symbols: what happened, on
// every pin"): the set, the words, the glyphs' outlines, the atlas's layout,
// and that the dark glyph reads on every severity's colour. Run with "npm test".
// The drawing itself is checked in the real page by tests/window/newsicons.test.mjs.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ATLAS_CELL, ATLAS_COLUMNS, ATLAS_MAPPING, atlasLayout, contrast, GLYPHS, LEGEND_NOTES, luminance, NEWS_SYMBOLS,
  SYMBOL_NAMES, symbolPrefix, symbolWords,
} from "./newsglyphs";
import { cleanPins, cleanRow, spotsKey, spotsOfPins, stormOf, symbolFromTags, symbolOf } from "./newslogic";
import { NEWS_COLOURS, NEWS_GLYPH_INK, SINKING } from "./palette";
import { NEWS_TAGS, STORM_NAMES } from "./protocol";
import type { NewsPin } from "./protocol";

const id = (n: number): string => `n:fake-press:${n.toString(16).padStart(12, "0")}`;

test("the set is the contract's, in the legend's order, and every symbol has a name and a glyph", () => {
  assert.deepEqual([...NEWS_SYMBOLS], ["earthquake", "tsunami", "storm", "flood", "wildfire", "volcano", "weather",
    "strike", "closure", "collision", "sinking", "security", "piracy", "port", "chokepoint", "oil", "trade", "air", "other"]);
  for (const symbol of NEWS_SYMBOLS) {
    assert.ok(SYMBOL_NAMES[symbol], `${symbol} has no name`);
    assert.ok(GLYPHS[symbol]?.length, `${symbol} has no glyph`);
  }
  assert.deepEqual(Object.keys(GLYPHS).sort(), [...NEWS_SYMBOLS].sort(), "a glyph for a symbol not in the set");
  for (const symbol of Object.keys(LEGEND_NOTES)) assert.ok((NEWS_SYMBOLS as readonly string[]).includes(symbol));
});

test("the glyphs are plain outlines in a box of 24 units, each one its own", () => {
  const seen = new Set<string>();
  for (const symbol of NEWS_SYMBOLS) {
    const shape = GLYPHS[symbol].map((part) => part.d).join("|");
    assert.ok(!seen.has(shape), `${symbol} looks like another symbol`);
    seen.add(shape);
    for (const part of GLYPHS[symbol]) {
      // Only path commands and figures: nothing that could load or run anything.
      assert.match(part.d, /^[MLHVCSQTAZmlhvcsqtaz0-9.,\s-]+$/, `${symbol}: ${part.d}`);
      assert.ok(part.fill || (part.width ?? 2.4) >= 1.9, `${symbol}: a line too thin to read at 12 pixels`);
      // Absolute figures stay inside the box (relative ones are small steps).
      for (const [, command, figures] of part.d.matchAll(/([MLHVCSQTAZ])([^MLHVCSQTAZa-z]*)/g)) {
        const numbers = (figures ?? "").match(/-?\d*\.?\d+/g)?.map(Number) ?? [];
        // (An arc's radii and flags are figures too, all of them between 0 and 24 here.)
        for (const number of numbers) assert.ok(number >= 0 && number <= 24, `${symbol}: ${command}${figures} leaves the box`);
      }
    }
  }
});

test("the words: a storm by its sea, and nothing in front for other", () => {
  assert.equal(symbolWords("storm", "typhoon"), "Typhoon");
  assert.equal(symbolWords("storm", "hurricane"), "Hurricane");
  assert.equal(symbolWords("storm", "cyclone"), "Cyclone");
  assert.equal(symbolWords("storm", null), "Tropical storm");
  assert.equal(symbolWords("collision"), "Collision or accident");
  assert.equal(symbolWords("chokepoint"), "Canal or strait");
  assert.equal(symbolPrefix("strike"), "Strike. ");
  assert.equal(symbolPrefix("storm", "typhoon"), "Typhoon. ");
  assert.equal(symbolPrefix("other"), "");
  assert.equal(SYMBOL_NAMES.sinking, "Sinking ship");
});

test("the atlas: every glyph its own square, in the order of the set, drawn once", () => {
  const { mapping, width, height } = atlasLayout();
  assert.equal(width, ATLAS_COLUMNS * ATLAS_CELL);
  assert.equal(height, Math.ceil(NEWS_SYMBOLS.length / ATLAS_COLUMNS) * ATLAS_CELL);
  const corners = new Set<string>();
  NEWS_SYMBOLS.forEach((symbol, index) => {
    const at = mapping[symbol];
    assert.deepEqual(at, { x: (index % ATLAS_COLUMNS) * ATLAS_CELL, y: Math.floor(index / ATLAS_COLUMNS) * ATLAS_CELL,
      width: ATLAS_CELL, height: ATLAS_CELL, mask: true });
    assert.ok(at.x + at.width <= width && at.y + at.height <= height);
    corners.add(`${at.x},${at.y}`);
  });
  assert.equal(corners.size, NEWS_SYMBOLS.length, "two glyphs share a square");
  // The map is handed the same object every frame.
  assert.deepEqual(ATLAS_MAPPING, mapping);
  assert.equal(ATLAS_MAPPING, ATLAS_MAPPING);
});

test("legible: the dark glyph reads on every severity's colour, and the white one on the sinking magenta", () => {
  assert.ok(Math.abs(luminance([255, 255, 255]) - 1) < 1e-9 && luminance([0, 0, 0]) === 0);
  assert.ok(Math.abs(contrast([0, 0, 0], [255, 255, 255]) - 21) < 1e-9);
  const measured: string[] = [];
  for (const severity of [1, 2, 3]) {
    const ratio = contrast(NEWS_GLYPH_INK, NEWS_COLOURS[severity]!);
    measured.push(`${severity}: ${ratio.toFixed(1)}`);
    assert.ok(ratio >= 4.5, `the glyph on severity ${severity} is only ${ratio.toFixed(2)} to 1`);
  }
  const sinking = contrast([255, 255, 255], SINKING);
  assert.ok(sinking >= 4.5, `the sinking glyph is only ${sinking.toFixed(2)} to 1`);
  console.log(`glyph ink against the severity colours: ${measured.join(", ")}; white on the sinking colour: ${sinking.toFixed(1)}`);
  // The colours themselves did not change.
  assert.deepEqual(NEWS_COLOURS.map((colour) => [...colour]),
    [[255, 221, 87], [255, 221, 87], [255, 140, 46], [255, 72, 72]]);
});

test("the window checks the symbol that arrives: from the tags when it is not of the set", () => {
  assert.equal(symbolOf("volcano", ["weather"]), "volcano");
  assert.equal(symbolOf("meteor", ["weather"]), "weather");
  assert.equal(symbolOf(undefined, ["chokepoint", "accident"]), "collision");
  assert.equal(symbolOf("strike", ["sinking", "accident"]), "sinking");
  assert.equal(symbolOf(42, []), "other");
  assert.equal(symbolFromTags(["port", "trade"]), "port");
  assert.equal(symbolFromTags([]), "other");
  // Every tag gives a symbol of the set.
  for (const tag of NEWS_TAGS) assert.ok((NEWS_SYMBOLS as readonly string[]).includes(symbolFromTags([tag])));
  assert.equal(stormOf("typhoon", "storm"), "typhoon");
  assert.equal(stormOf("typhoon", "flood"), null);
  assert.equal(stormOf("monsoon", "storm"), null);
  for (const name of STORM_NAMES) assert.equal(stormOf(name, "storm"), name);

  const row = cleanRow({
    id: id(1), kind: "alert", title: "Red alert: made-up cyclone TESTONE", tags: ["weather"], severity: 3,
    lat: 18.5, lon: 116, located: "source", ping: true, symbol: "storm", storm_name: "typhoon",
  });
  assert.deepEqual([row?.symbol, row?.storm_name], ["storm", "typhoon"]);
  // An older engine sends neither: the tags decide.
  const old = cleanRow({ id: id(2), kind: "press", title: "Made-up dock strike", tags: ["strike", "port"] });
  assert.deepEqual([old?.symbol, old?.storm_name], ["strike", null]);
});

test("a pin carries its symbol, an older pin gets one from its tags, and a circle shows the chosen item's", () => {
  const pins = cleanPins([
    [id(1), 10, 20, 1, "press", "Made-up dock strike", ["strike", "port"], false, "strike", null],
    [id(2), 10, 20, 3, "alert", "Made-up typhoon", ["weather"], false, "storm", "typhoon"],
    [id(3), 40, 50, 2, "alert", "Made-up older pin", ["closure"], true],
    [id(4), 40, 60, 2, "alert", "Made-up odd pin", ["weather"], false, "<script>", "monsoon"],
  ]);
  assert.deepEqual(pins.map((pin) => pin.slice(8)), [["strike", null], ["storm", "typhoon"], ["closure", null], ["weather", null]]);
  const spots = spotsOfPins(pins as NewsPin[], 5);
  // The two at one place share a circle: it shows the most severe item's symbol.
  const shared = spots.find((spot) => spot.ids.length === 2)!;
  assert.deepEqual([shared.id, shared.symbol, shared.storm], [id(2), "storm", "typhoon"]);
  // A pin with no symbol at all (as built by hand) still gets one.
  assert.equal(spotsOfPins([[id(5), 1, 2, 1, "press", "x", ["port"]]], 3)[0]!.symbol, "port");
  // The key of the circles changes with the symbol, so the glyph is drawn anew.
  const before = spotsKey(spotsOfPins([[id(6), 1, 2, 1, "press", "x", ["port"], false, "port", null]], 3));
  const after = spotsKey(spotsOfPins([[id(6), 1, 2, 1, "press", "x", ["port"], false, "flood", null]], 3));
  assert.notEqual(before, after);
});
