// Tests of the room each letter of a map label takes, and of which words are
// drawn as one picture. Run with "npm test". Every name here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { drawableText, glyphPixels, glyphRoom, needsShaping } from "./glyphlogic";
import type { GlyphMetrics } from "./glyphlogic";

const BUFFER = 4;
const glyph = (glyphLeft: number, glyphWidth: number, glyphAdvance: number, glyphTop = 46, glyphHeight = 46): GlyphMetrics => ({
  width: glyphWidth + 2 * BUFFER, height: glyphHeight + 2 * BUFFER, glyphWidth, glyphHeight, glyphTop, glyphLeft, glyphAdvance,
});

test("a letter whose ink starts right of the pen keeps that gap before its ink, in a room just as wide", () => {
  // A "b": ink 4 px right of the pen.
  assert.deepEqual(glyphRoom(glyph(4, 31, 38.6, 51, 52)), { pad: 4, width: 35, advance: 38.6, ascent: 51, descent: 1 });
  // Ink right at the pen.
  assert.deepEqual(glyphRoom(glyph(0, 20, 22)), { pad: 0, width: 20, advance: 22, ascent: 46, descent: 0 });
});

test("a letter whose ink starts left of the pen (a 'j') stands at the pen and moves the pen on by as much more", () => {
  // REVIEWED (4 December 2026): its room was its ink less that overhang twice over, so the drawing
  // spilled into the next letter's room and "Djibouti" read "D", a mark, and a "k"'s stem.
  const room = glyphRoom(glyph(-6, 22, 16.7, 46, 66));
  assert.equal(room.pad, 0);
  assert.equal(room.width, 22, "the room holds the whole ink");
  assert.equal(room.advance, 22.7, "the pen moves on past the ink: nothing runs into the next letter");
  assert.deepEqual([room.ascent, room.descent], [46, 20]);
});

test("a space has no ink and no room, only its advance", () => {
  assert.deepEqual(glyphRoom({ width: 8, height: 8, glyphWidth: 0, glyphHeight: 0, glyphTop: 0, glyphLeft: 0, glyphAdvance: 17 }),
    { pad: 0, width: 0, advance: 17, ascent: 0, descent: 0 });
});

test("the pixels: the distances in the alpha channel, after the empty columns", () => {
  const out = glyphPixels([10, 20, 30, 40, 50, 60], 3, 2, 2);
  assert.equal(out.length, 5 * 2 * 4);
  const alpha = Array.from({ length: 10 }, (_, i) => out[4 * i + 3]);
  assert.deepEqual(alpha, [0, 0, 10, 20, 30, 0, 0, 40, 50, 60]);
  assert.ok(Array.from(out).every((value, i) => i % 4 === 3 || value === 0), "only alpha is set");
  assert.deepEqual(Array.from(glyphPixels([7], 1, 1, 0)), [0, 0, 0, 7]);
});

test("an accent written as a separate mark is joined to its letter", () => {
  const separate = "Éclair-Sur-Tést";
  assert.equal(drawableText(separate), "Éclair-Sur-Tést");
  assert.equal(drawableText("Plain Testhaven"), "Plain Testhaven");
});

test("Latin with accents, Greek, Cyrillic, Chinese and Japanese are drawn letter by letter", () => {
  for (const words of ["Djibouti", "Abcdefghijklm nopqrstuvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789",
    "Ångström-Éclair Çaïque Ñoño Øresby Łódźka Şişli Žabčice Straße", "Αθήνα Τεστ", "Тестоград", "测试港", "テスト港",
    "Hồ Test Minh", "Koskela, Finland\n1,075 km in a straight line · not the sea route"]) {
    assert.equal(needsShaping(drawableText(words)), false, words);
  }
});

test("writing that joins or runs right to left is drawn as one picture by the browser", () => {
  for (const words of ["جيبوتي", "Port of حيفا, Testland", "חיפה", "परीक्षा", "ทดสอบ", "តេស្ត", "Test‏name",
    "Testhaven 🚢", "Tést̂̃"]) {
    assert.equal(needsShaping(drawableText(words)), true, words);
  }
});
