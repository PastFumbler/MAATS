// The letters of the map's own labels, drawn: the font renderer every outlined
// (SDF) TextLayer uses, and a picture of whole words for writing that cannot
// be drawn letter by letter. The reasons are in glyphlogic.ts and in
// docs/ARCHITECTURE.md, "Rendering rules", "Letters on the map".
//
// deck.gl keeps ONE picture of letters for all TextLayers of the same font,
// weight and settings. Every such layer must therefore draw its letters the
// same way: each outlined TextLayer spreads SDF_TEXT into its props.

import type { TextLayerProps } from "@deck.gl/layers";
// The very library deck.gl draws its outlined letters with (a dependency of @deck.gl/layers).
import TinySDF from "@mapbox/tiny-sdf";

import { glyphPixels, glyphRoom } from "./glyphlogic";
import type { GlyphMetrics } from "./glyphlogic";

type FontRenderer = ReturnType<NonNullable<TextLayerProps["_getFontRenderer"]>>;
type FontSettings = Parameters<NonNullable<TextLayerProps["_getFontRenderer"]>>[0];

/** The font of every label on the map: a font of this machine, nothing is fetched. */
export const MAP_FONT = '"Segoe UI", system-ui, sans-serif';

/**
 * deck.gl asks for a renderer each time it adds letters to its picture. Each
 * letter is drawn once, and measured from that very drawing, so that the room
 * it is given and the pixels put there always agree.
 */
function sdfRenderer(settings: FontSettings): FontRenderer {
  const { fontSize, buffer, radius, cutoff, fontFamily, fontWeight } = settings;
  const sdf = new TinySDF({ fontSize, buffer, radius, cutoff, fontFamily, fontWeight: String(fontWeight) });
  const drawn = new Map<string, GlyphMetrics & { data: Uint8ClampedArray }>();
  const draw = (char: string): GlyphMetrics & { data: Uint8ClampedArray } => {
    let glyph = drawn.get(char);
    if (!glyph) {
      glyph = sdf.draw(char);
      drawn.set(char, glyph);
    }
    return glyph;
  };
  let font: { ascent: number; descent: number } | null = null;
  return {
    measure(char?: string) {
      if (char === undefined) {
        // The font's own height (deck.gl centres a line by it), as deck.gl measures it.
        if (!font) {
          const context = document.createElement("canvas").getContext("2d");
          let ascent = fontSize * 0.9, descent = fontSize * 0.3;
          if (context) {
            context.font = `${fontWeight} ${fontSize}px ${fontFamily}`;
            const metrics = context.measureText("A");
            if (metrics.fontBoundingBoxAscent) {
              ascent = Math.ceil(metrics.fontBoundingBoxAscent);
              descent = Math.ceil(metrics.fontBoundingBoxDescent);
            }
          }
          font = { ascent, descent };
        }
        return { advance: 0, width: 0, ...font };
      }
      const { width, advance, ascent, descent } = glyphRoom(draw(char));
      return { advance, width, ascent, descent };
    },
    draw(char: string) {
      const glyph = draw(char);
      const { pad } = glyphRoom(glyph);
      const pixels = glyphPixels(glyph.data, glyph.width, glyph.height, pad);
      return { data: new ImageData(pixels, glyph.width + pad, glyph.height), left: buffer, top: buffer };
    },
  };
}

/** Spread into every outlined TextLayer (with its own fontWeight). */
export const SDF_TEXT = {
  fontFamily: MAP_FONT,
  fontSettings: { sdf: true },
  _getFontRenderer: sdfRenderer,
} as const;

// ---------------------------------------------------------------- words as one picture

/** How many picture pixels a screen pixel gets: sharp on a screen at up to three times the size. */
const PICTURE_SHARPNESS = 3;

export interface WordsPicture {
  /** A data: address, for an IconLayer's iconAtlas. */
  url: string;
  /** Its size in screen pixels, at `size`. */
  width: number;
  height: number;
  /** Its size in its own pixels (PICTURE_SHARPNESS times as many), for the IconLayer's mapping. */
  pixelWidth: number;
  pixelHeight: number;
}

/**
 * Words drawn by the browser as one picture, as on a page: joined, shaped and
 * in their own direction (Arabic, Hebrew, Devanagari ...). White letters with a
 * dark halo on a dark box with rounded corners, the box `padding` (screen
 * pixels) round them, one line per "\n". `size` in screen pixels.
 */
export function wordsPicture(words: string, look: {
  size: number; weight: number; lineHeight: number; padding: [number, number];
  ink: string; halo: string; box: string;
}): WordsPicture {
  const k = PICTURE_SHARPNESS;
  const lines = words.split("\n");
  const canvas = document.createElement("canvas");
  const measure = canvas.getContext("2d");
  if (!measure) throw new Error("no 2D canvas to draw words on");
  const font = `${look.weight} ${look.size * k}px ${MAP_FONT}`;
  measure.font = font;
  const textWidth = Math.max(...lines.map((line) => measure.measureText(line).width)) / k;
  const lineStep = look.size * look.lineHeight;
  const width = Math.ceil(textWidth + 2 * look.padding[0]);
  const height = Math.ceil(lines.length * lineStep + 2 * look.padding[1]);
  canvas.width = width * k;
  canvas.height = height * k;
  const context = canvas.getContext("2d")!;
  context.scale(k, k);
  context.fillStyle = look.box;
  context.beginPath();
  context.roundRect(0, 0, width, height, 2);
  context.fill();
  context.font = `${look.weight} ${look.size}px ${MAP_FONT}`;
  context.textBaseline = "middle";
  context.direction = "ltr";
  context.lineJoin = "round";
  lines.forEach((line, index) => {
    const y = look.padding[1] + lineStep * (index + 0.5);
    context.lineWidth = 3;
    context.strokeStyle = look.halo;
    context.strokeText(line, look.padding[0], y);
    context.fillStyle = look.ink;
    context.fillText(line, look.padding[0], y);
  });
  return { url: canvas.toDataURL(), width, height, pixelWidth: canvas.width, pixelHeight: canvas.height };
}
