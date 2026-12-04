// The letters of the map's own labels (ships' names, race tags, the place on
// show), without a page: tested without a browser. The drawing is in
// glyphs.ts. See docs/ARCHITECTURE.md, "Rendering rules", "Letters on the map".
//
// Why this exists: deck.gl's TextLayer draws each letter from a shared picture
// of letters (its "font atlas"). deck.gl 9.4 sets aside room for a letter in
// that picture by one measure, while the library that draws the letter
// (@mapbox/tiny-sdf 2.3) crops it to the ink, which reaches further for a
// letter whose ink starts left of where the pen stands ("j", whose tail hooks
// back under the letter before it). Such a letter spilled into its
// neighbour's room, the neighbour was drawn over it, and "Djibouti" came out
// as "D", a stray mark, and the stem of the "k" (4 December 2026). Here each
// letter is given exactly the room of its own drawing.

/** What tiny-sdf says of a letter it has drawn (its `draw` result, less the pixels). */
export interface GlyphMetrics {
  /** The drawing's size: the ink plus `buffer` pixels on every side. */
  width: number;
  height: number;
  /** The ink's size. */
  glyphWidth: number;
  glyphHeight: number;
  /** From the baseline up to the top of the ink. */
  glyphTop: number;
  /** From the pen to the left edge of the ink: negative when the ink starts left of the pen ("j"). */
  glyphLeft: number;
  /** How far the pen moves on after the letter. */
  glyphAdvance: number;
}

/**
 * The room a letter takes in the shared picture, and how it is placed.
 *
 * deck.gl puts the left edge of a letter's ink where the pen stands. A letter
 * whose ink starts to the right of the pen (most of them) gets that many
 * empty columns before its ink (`pad`), so that it stands where the font puts
 * it. A letter whose ink starts LEFT of the pen cannot reach back (deck.gl
 * has no way to draw left of the pen): it stands at the pen, and the pen moves
 * on by that much more, so that it never runs into the next letter. Its tail
 * then no longer tucks under the letter before; nothing is cut and nothing
 * overlaps.
 */
export function glyphRoom(glyph: GlyphMetrics): {
  pad: number; width: number; advance: number; ascent: number; descent: number;
} {
  const pad = Math.max(0, Math.round(glyph.glyphLeft));
  const reachBack = Math.max(0, -glyph.glyphLeft);
  return {
    pad,
    width: pad + glyph.glyphWidth,
    advance: glyph.glyphAdvance + reachBack,
    ascent: glyph.glyphTop,
    descent: glyph.glyphHeight - glyph.glyphTop,
  };
}

/**
 * A letter's distances (one byte a pixel, `width` by `height`) as the pixels
 * deck.gl takes (red, green, blue, alpha; only alpha counts), with `pad`
 * empty columns on the left.
 */
export function glyphPixels(distances: ArrayLike<number>, width: number, height: number, pad: number): Uint8ClampedArray<ArrayBuffer> {
  const wide = width + pad;
  const out = new Uint8ClampedArray(wide * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out[4 * (y * wide + x + pad) + 3] = distances[y * width + x]!;
  }
  return out;
}

/** The same words in one fixed form: an accent written as a separate mark is joined to its letter. */
export function drawableText(text: string): string {
  return text.normalize("NFC");
}

/**
 * Writing that letters drawn one by one cannot show: scripts whose letters
 * join or change shape by their neighbours or are read right to left (Arabic,
 * Hebrew, Syriac, Thaana, N'Ko, the Indian and South-East Asian scripts,
 * Tibetan, Mongolian), marks that sit on another letter and are still separate
 * after `drawableText`, direction marks, emoji sequences and variation
 * selectors. Such words are drawn as one picture by the browser instead (see
 * glyphs.ts), which shapes and orders them as any page does.
 */
const NEEDS_SHAPING = new RegExp(
  "[\\u0590-\\u08FF\\uFB1D-\\uFDFF\\uFE70-\\uFEFF\\u0900-\\u0DFF\\u0E00-\\u0FFF\\u1000-\\u109F"
  + "\\u1780-\\u18AF\\u1A00-\\u1AFF\\u1B00-\\u1BFF\\uA800-\\uA8FF\\uA900-\\uA9FF\\uAA00-\\uAAFF"
  + "\\u200C-\\u200F\\u202A-\\u202E\\u2066-\\u2069\\uFE00-\\uFE0F]|\\p{M}|\\p{Extended_Pictographic}",
  "u");

/** True when the words cannot be drawn letter by letter (see NEEDS_SHAPING). `text` as drawableText gives it. */
export function needsShaping(text: string): boolean {
  return NEEDS_SHAPING.test(text);
}
