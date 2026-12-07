// The news symbols (docs/ARCHITECTURE.md, "News symbols: what happened, on
// every pin"): one small glyph for WHAT happened, drawn on a pin whose colour
// says HOW SERIOUS it is. This is the one place they are drawn: the map's
// circles and sinking markers, the hover card, the News tab's list, item view
// and legend all take them from here, and so will the natural-hazards layer.
//
// Every glyph is a few outlines in a box of 24 by 24 units, the same outline
// language as the icons of index.html: a part is either filled or drawn as a
// line of a given width. They were drawn for Planeteer - MAATS: no icon
// library, nobody else's artwork. Simple, heavy shapes, because on the map a
// glyph is 12 pixels across.
//
// For the map they are painted ONCE into one picture (the atlas, 64 by 64
// pixels a glyph) that deck.gl draws from; nothing is painted per frame.
// The parts without a page (the set, the words, the atlas's layout, the
// contrast of ink and colour) are plain reckoning, tested by
// newsglyphs.test.ts.

import { NEWS_SYMBOLS } from "./protocol";
import type { NewsSymbol, StormName } from "./protocol";

export { NEWS_SYMBOLS };
export type { NewsSymbol };

// ---------------------------------------------------------------- the words

/** What each symbol is called (the hover card, the item view, the legend). */
export const SYMBOL_NAMES: Record<NewsSymbol, string> = {
  earthquake: "Earthquake", tsunami: "Tsunami", storm: "Tropical storm", flood: "Flood", wildfire: "Wildfire",
  volcano: "Volcano", weather: "Weather", strike: "Strike", closure: "Closure", collision: "Collision or accident",
  sinking: "Sinking ship", security: "Conflict and security", piracy: "Piracy", port: "Port",
  chokepoint: "Canal or strait", oil: "Oil and fuel", trade: "Rates and trade", air: "Air cargo", other: "Other",
};

/** A few more words in the legend, where the name alone does not say it all. */
export const LEGEND_NOTES: Partial<Record<NewsSymbol, string>> = {
  storm: "hurricane, typhoon or cyclone, by its sea",
  weather: "fog, gales, ice, heat, low water",
  closure: "a port, canal or airport closed or halted",
  collision: "also groundings and fires on board",
};

const STORM_WORDS: Record<StormName, string> = { hurricane: "Hurricane", typhoon: "Typhoon", cyclone: "Cyclone" };

/** The words for what an item is about: "Typhoon" for a storm of the North West Pacific, "Strike", "Port" ... */
export function symbolWords(symbol: NewsSymbol, storm: StormName | null = null): string {
  if (symbol === "storm" && storm !== null) return STORM_WORDS[storm] ?? SYMBOL_NAMES.storm;
  return SYMBOL_NAMES[symbol] ?? SYMBOL_NAMES.other;
}

/** "Typhoon. " put in front of the kind of item; nothing for "other". */
export function symbolPrefix(symbol: NewsSymbol, storm: StormName | null = null): string {
  return symbol === "other" ? "" : `${symbolWords(symbol, storm)}. `;
}

// ---------------------------------------------------------------- the glyphs

/** One outline of a glyph: filled (with holes where `evenodd`), or a line `width` units wide. */
export interface GlyphPart { d: string; fill?: true; evenodd?: true; width?: number; }

/** The width of a line where a part does not say. */
export const LINE_WIDTH = 2.4;

/** Each glyph in a box of 24 by 24 units. */
export const GLYPHS: Record<NewsSymbol, readonly GlyphPart[]> = {
  // A seismograph's jagged line.
  earthquake: [{ d: "M2 13H5.5L8 6L12 19L15.5 8L18 14H22", width: 2.8 }],
  // A breaking wave.
  tsunami: [{
    d: "M2 20.5C2.6 12.4 7.4 5 14.6 5C18.6 5 21.4 7.6 21.7 11.2C20 9.7 16.8 9.6 15.5 11.9C14.2 14.3 15.9 17.2 19.2 17.4"
      + "C17.6 19.4 15.4 20.5 12.6 20.5Z", fill: true,
  }],
  // The storm sign: a middle and two curved arms, the same turned half round.
  storm: [
    { d: "M12 8.1A3.9 3.9 0 1 0 12 15.9A3.9 3.9 0 1 0 12 8.1Z", fill: true },
    { d: "M8.6 10.4C7.9 6.5 10.5 3.4 15.8 3.1M15.4 13.6C16.1 17.5 13.5 20.6 8.2 20.9", width: 2.7 },
  ],
  // A roof over two wave lines.
  flood: [
    { d: "M4.5 11.5L12 4.5L19.5 11.5H17V13.5H7V11.5Z", fill: true },
    { d: "M2.5 16.8q2.375-1.9 4.75 0t4.75 0t4.75 0t4.75 0M2.5 21q2.375-1.9 4.75 0t4.75 0t4.75 0t4.75 0", width: 2.2 },
  ],
  // A flame over a line of ground.
  wildfire: [
    {
      d: "M12 2.5C13 6 17.5 8 17.5 13.2A5.5 5.5 0 0 1 6.5 13.2C6.5 10.6 7.7 8.9 9.2 7.8C9.1 9.8 9.8 11.1 11 11.7"
        + "C10.6 8.6 11 5.4 12 2.5Z"
        // (its inner tongue left open: a flame, not a drop of oil)
        + "M12 11.4C12.9 13.1 14.4 14.1 14.4 15.9A2.4 2.4 0 0 1 9.6 15.9C9.6 14.1 11.1 13.1 12 11.4Z",
      fill: true, evenodd: true,
    },
    { d: "M3.5 21.5H20.5", width: 2.2 },
  ],
  // A mountain with three puffs over its top.
  volcano: [
    { d: "M2 21L8.6 10.5H15.4L22 21Z", fill: true },
    { d: "M10 7.6L8.6 4.2M12 7V3M14 7.6L15.4 4.2", width: 2.2 },
  ],
  // A cloud.
  weather: [{ d: "M7.2 18.5A4.7 4.7 0 0 1 6.4 9.2A6 6 0 0 1 17.8 8.2A5.2 5.2 0 0 1 17.6 18.5Z", fill: true }],
  // A picket sign.
  strike: [
    { d: "M3.5 3H20.5V13.5H3.5Z", fill: true },
    { d: "M12 13.5V21.5", width: 2.8 },
  ],
  // A no-entry sign.
  closure: [{ d: "M12 3A9 9 0 1 0 12 21A9 9 0 1 0 12 3ZM6.5 10.3H17.5V13.7H6.5Z", fill: true, evenodd: true }],
  // A burst: something hit.
  collision: [{
    d: "M12 1.5L13.3 8.86L19.42 4.58L15.14 10.7L22.5 12L15.14 13.3L19.42 19.42L13.3 15.14L12 22.5L10.7 15.14"
      + "L4.58 19.42L8.86 13.3L1.5 12L8.86 10.7L4.58 4.58L10.7 8.86Z", fill: true,
  }],
  // A hull heeled over on a wave line: the sinking marker's own sign (#i-sinking in index.html).
  sinking: [
    { d: "M6.1 8.7L19.3 13.5L16 16.6L6.6 13.2Z", fill: true },
    { d: "M12.7 11.1L14.7 5.5", width: 1.9 },
    { d: "M2.5 18.6q2.4-1.7 4.8 0t4.8 0t4.8 0t4.8 0", width: 2 },
  ],
  // A shield.
  security: [{ d: "M12 2.5L19.5 5.2V11C19.5 15.8 16.4 19.4 12 21.5C7.6 19.4 4.5 15.8 4.5 11V5.2Z", fill: true }],
  // A skull over crossed bones.
  piracy: [
    {
      d: "M12 2.8C7.9 2.8 5 5.6 5 9.4C5 11.7 6.1 13.4 7.8 14.4V16.8H16.2V14.4C17.9 13.4 19 11.7 19 9.4C19 5.6 16.1 2.8 12 2.8Z"
        + "M9.2 8.2A1.8 1.8 0 1 0 9.2 11.8A1.8 1.8 0 1 0 9.2 8.2ZM14.8 8.2A1.8 1.8 0 1 0 14.8 11.8A1.8 1.8 0 1 0 14.8 8.2Z",
      fill: true, evenodd: true,
    },
    { d: "M5 18.4L19 21.6M19 18.4L5 21.6", width: 2.2 },
  ],
  // An anchor.
  port: [{
    d: "M12 2.6A2.1 2.1 0 1 0 12 6.8A2.1 2.1 0 1 0 12 2.6ZM12 6.8V20.5M8 9.8H16"
      + "M4.5 13.5C4.5 17.6 8 20.5 12 20.5C16 20.5 19.5 17.6 19.5 13.5", width: 2.3,
  }],
  // Two banks with a narrow passage between them.
  chokepoint: [{
    d: "M2 3H7.5C7.5 7.5 9.4 9.5 9.4 12C9.4 14.5 7.5 16.5 7.5 21H2Z"
      + "M22 3H16.5C16.5 7.5 14.6 9.5 14.6 12C14.6 14.5 16.5 16.5 16.5 21H22Z", fill: true,
  }],
  // A drop.
  oil: [{ d: "M12 2.5C9.2 6.8 6 10.4 6 14.6A6 6 0 0 0 18 14.6C18 10.4 14.8 6.8 12 2.5Z", fill: true }],
  // A line rising to an arrow.
  trade: [{ d: "M3 18L9 12L13 15.5L20.5 8M14.8 7.6H20.9V13.7", width: 3 }],
  // An aeroplane seen from above.
  air: [{
    d: "M12 2.2C12.9 2.2 13.4 3.2 13.4 4.4V9.2L21.5 13.8V16L13.4 13.4V18.2L16 20.2V21.8L12 20.6L8 21.8V20.2L10.6 18.2"
      + "V13.4L2.5 16V13.8L10.6 9.2V4.4C10.6 3.2 11.1 2.2 12 2.2Z", fill: true,
  }],
  // A folded newspaper.
  other: [{
    d: "M4 4.5H20V19.5H4ZM6.8 7.4H17.2V10.4H6.8ZM6.8 12.4H17.2V13.8H6.8ZM6.8 15.6H13.6V17H6.8Z", fill: true, evenodd: true,
  }],
};

// ---------------------------------------------------------------- the atlas (the map draws from it)

/** One glyph in the atlas is this many pixels square. */
export const ATLAS_CELL = 64;
/** Glyphs in a row of the atlas. */
export const ATLAS_COLUMNS = 5;

/** Where each glyph stands in the atlas, as deck.gl's IconLayer wants it (`mask`: drawn in the colour asked for). */
export type AtlasMapping = Record<NewsSymbol, { x: number; y: number; width: number; height: number; mask: true }>;

/** The atlas's layout: the glyphs in the order of the set, ATLAS_COLUMNS a row. */
export function atlasLayout(cell = ATLAS_CELL, columns = ATLAS_COLUMNS): { mapping: AtlasMapping; width: number; height: number } {
  const mapping = {} as AtlasMapping;
  NEWS_SYMBOLS.forEach((symbol, index) => {
    mapping[symbol] = { x: (index % columns) * cell, y: Math.floor(index / columns) * cell, width: cell, height: cell, mask: true };
  });
  return { mapping, width: columns * cell, height: Math.ceil(NEWS_SYMBOLS.length / columns) * cell };
}

/** The layout, made once: the same object every frame, so that deck.gl never looks at it twice. */
export const ATLAS_MAPPING: AtlasMapping = atlasLayout().mapping;

let atlas: string | null = null;
let draws = 0;

/**
 * Paints one glyph, white, into a 2D context whose box is 24 units (the caller has scaled it).
 * (The natural hazards' atlas is painted with it too: hazardglyphs.ts.)
 */
export function paint(context: CanvasRenderingContext2D, parts: readonly GlyphPart[]): void {
  context.fillStyle = context.strokeStyle = "#fff";
  context.lineJoin = context.lineCap = "round";
  for (const part of parts) {
    const path = new Path2D(part.d);
    if (part.fill) context.fill(path, part.evenodd ? "evenodd" : "nonzero");
    else {
      context.lineWidth = part.width ?? LINE_WIDTH;
      context.stroke(path);
    }
  }
}

/**
 * The atlas, painted the first time it is asked for and kept: a picture (as
 * a data address) with every glyph white on nothing, which deck.gl tints.
 */
export function glyphAtlas(): string {
  if (atlas !== null) return atlas;
  const { width, height } = atlasLayout();
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2D canvas to paint the news symbols on");
  for (const symbol of NEWS_SYMBOLS) {
    const at = ATLAS_MAPPING[symbol];
    context.save();
    context.translate(at.x, at.y);
    context.scale(ATLAS_CELL / 24, ATLAS_CELL / 24);
    paint(context, GLYPHS[symbol]);
    context.restore();
  }
  atlas = canvas.toDataURL();
  draws++;
  return atlas;
}

/** How often the atlas has been painted in this page (for tests: once, whatever happens on the map). */
export function glyphAtlasDraws(): number {
  return draws;
}

// ---------------------------------------------------------------- for the page

const SVG = "http://www.w3.org/2000/svg";

function parts(group: SVGElement, symbol: NewsSymbol): void {
  drawParts(group, GLYPHS[symbol] ?? GLYPHS.other);
}

/** A glyph's parts as paths of an SVG group, in the colour of the text around it (hazardglyphs.ts uses it too). */
export function drawParts(group: SVGElement, glyph: readonly GlyphPart[]): void {
  for (const part of glyph) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", part.d);
    if (part.fill) {
      path.setAttribute("fill", "currentColor");
      path.setAttribute("stroke", "none");
      if (part.evenodd) path.setAttribute("fill-rule", "evenodd");
    } else {
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", String(part.width ?? LINE_WIDTH));
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
    }
    group.append(path);
  }
}

/** The glyph alone, in the colour of the text around it (class "icon news-glyph", data-symbol). */
export function glyphSvg(symbol: NewsSymbol): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "icon news-glyph");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.symbol = symbol;
  parts(svg, symbol);
  return svg;
}

/** Where the glyph stands on a pin's sign: half its size, in the middle of the disc. */
export const SIGN_GLYPH_SCALE = 0.52;

/**
 * A pin's sign for the page, as it looks on the map: a disc in the colour of
 * the element (its severity's, set by styles.css), the glyph on it in the dark
 * ink, and the ring round it (the ring is a line that takes the element's
 * stroke: `stroke: none` takes it away for a read item). Class "icon
 * news-sign", data-symbol.
 */
export function pinSignSvg(symbol: NewsSymbol): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "icon news-sign");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.dataset.symbol = symbol;
  const ring = document.createElementNS(SVG, "circle");
  ring.setAttribute("class", "news-sign-ring");
  ring.setAttribute("cx", "12");
  ring.setAttribute("cy", "12");
  ring.setAttribute("r", "10.8");
  const disc = document.createElementNS(SVG, "circle");
  disc.setAttribute("class", "news-sign-disc");
  disc.setAttribute("cx", "12");
  disc.setAttribute("cy", "12");
  disc.setAttribute("r", "8");
  disc.setAttribute("fill", "currentColor");
  disc.setAttribute("stroke", "none");
  const glyph = document.createElementNS(SVG, "g");
  glyph.setAttribute("class", "news-sign-glyph");
  const shift = 12 - 12 * SIGN_GLYPH_SCALE;
  glyph.setAttribute("transform", `translate(${shift} ${shift}) scale(${SIGN_GLYPH_SCALE})`);
  parts(glyph, symbol);
  svg.append(ring, disc, glyph);
  return svg;
}

// ---------------------------------------------------------------- legible: ink against colour

type Rgb = readonly [number, number, number];

/** The relative luminance of a colour (WCAG 2), 0 for black to 1 for white. */
export function luminance([r, g, b]: Rgb): number {
  const linear = (value: number): number => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

/** The contrast of two colours (WCAG 2): 1 for none, 21 for black on white. */
export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}
