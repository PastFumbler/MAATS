// Colours of the fleet. Ships are a cool family, planes a warm one, so the two
// can be told apart at a glance; the class picks the shade within the family.

import { KIND_PLANE } from "./protocol";

type Rgb = readonly [number, number, number];

// Order follows the class codes in docs/ARCHITECTURE.md.
const SHIP_COLOURS: readonly Rgb[] = [
  [128, 158, 190], // other
  [58, 162, 255],  // cargo
  [112, 122, 255], // tanker
  [64, 226, 236],  // passenger
  [72, 214, 160],  // fishing
  [44, 172, 176],  // tug or service
  [172, 142, 255], // pleasure
  [156, 236, 255], // high-speed
];

const PLANE_COLOURS: readonly Rgb[] = [
  [216, 178, 138], // other
  [255, 198, 56],  // airliner
  [255, 234, 128], // light
  [255, 148, 56],  // helicopter
  [255, 88, 70],   // military
  [255, 128, 172], // business jet
];

/** Unknown class codes fall back to "other". */
export function classColour(kind: 0 | 1, cls: number): Rgb {
  const family = kind === KIND_PLANE ? PLANE_COLOURS : SHIP_COLOURS;
  return family[cls] ?? family[0]!;
}

type Rgba = [number, number, number, number];

/** Dark rim that keeps dots readable on the light map style too. */
export const RIM_COLOUR: Rgba = [6, 10, 16, 210];

/**
 * Colours of what is written and drawn over the map, for a dark map and for a
 * light one. The rings are the interface's amber (--accent in styles.css),
 * deepened on the light map where the pale one would not show.
 */
export interface Ink {
  label: Rgba; halo: Rgba; ring: Rgba;
  /** The thin outline round each ship's and each plane's shape or dot. */
  shipRim: Rgba; planeRim: Rgba;
}
export const INK_ON_DARK: Ink = {
  label: [214, 226, 238, 255], halo: [6, 10, 16, 235], ring: [255, 184, 77, 245],
  shipRim: RIM_COLOUR, planeRim: RIM_COLOUR,
};
export const INK_ON_LIGHT: Ink = {
  label: [16, 24, 34, 255], halo: [255, 255, 255, 235], ring: [150, 78, 0, 245],
  shipRim: RIM_COLOUR, planeRim: RIM_COLOUR,
};

/**
 * News circles, by severity: 1 a notice (yellow), 2 a warning (orange), 3
 * severe (red). Kept apart from the ships' blues, the planes' ambers and the
 * cameras' greens; the same three are in styles.css as --news-1 to --news-3.
 */
export const NEWS_NOTICE: Rgb = [255, 221, 87];
export const NEWS_WARNING: Rgb = [255, 140, 46];
export const NEWS_SEVERE: Rgb = [255, 72, 72];
export const NEWS_COLOURS: readonly Rgb[] = [NEWS_NOTICE, NEWS_NOTICE, NEWS_WARNING, NEWS_SEVERE];
/**
 * The glyph on a news circle ("News symbols"): the dark of the old dark
 * middle, on the severity's colour. At least 4.5 to 1 against all three
 * (newsglyphs.test.ts works it out); the same as --news-glyph-ink in styles.css.
 */
export const NEWS_GLYPH_INK: Rgb = [16, 20, 28];
/**
 * A disease outbreak's plate ("Disease outbreaks"), by the agency's own level (outbreaklogic.ts, outbreakTone):
 * 2 to 4 the steps Travel advice gives a government's levels (the news colours), 1 a calm blue-grey, and a plain
 * grey for an agency the window does not know. The same as --outbreak-0 to --outbreak-4 in styles.css.
 */
export const OUTBREAK_LEVEL_0: Rgb = [176, 182, 190];
export const OUTBREAK_LEVEL_1: Rgb = [150, 184, 214];
export const OUTBREAK_COLOURS: readonly Rgb[] = [OUTBREAK_LEVEL_0, OUTBREAK_LEVEL_1, NEWS_NOTICE, NEWS_WARNING, NEWS_SEVERE];
/** The rim round the news circle whose item is open in the panel. */
export const NEWS_CHOSEN_RIM: Rgba = [255, 255, 255, 255];

/**
 * A sinking ship ("Sinking ships"): a deep magenta, used for nothing else, so
 * that its marker is never taken for a news circle, a ship or a plane. The
 * same as --sinking in styles.css.
 */
export const SINKING: Rgb = [214, 36, 150];
