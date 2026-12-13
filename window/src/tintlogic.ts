// Travel advice on the map: the map colours' reckoning (docs/ARCHITECTURE.md,
// "On the map and the country card"). Pure, so that it can be tested without a
// browser (tintlogic.test.ts); countries.ts draws what this works out, and
// ui/advisorytint.ts shows the switch, the legend and the government choice.
//
// This is GOVERNMENT TRAVEL ADVICE for travellers, not a military alert or
// threat level. Each government ranks its advice in four steps, lowest first,
// and its top is "do not travel": this is the ONE place in the page where the
// steps of different governments are lined up, by position. Nothing is added,
// averaged or shown as a number.
//
//   Step | Colour            | US (own words)                        | Canada (own words)                   | UK, whole country (own words)
//   1    | none              | Level 1: Exercise Normal Precautions  | Exercise normal security precautions | No advice against travel (to the whole country)
//   2    | yellow            | Level 2: Exercise Increased Caution   | Exercise a high degree of caution    | (none: the UK's step 2 is "travel to parts", shown as stripes)
//   3    | orange            | Level 3: Reconsider Travel            | Avoid non-essential travel           | Advises against all but essential travel to the whole country
//   4    | red               | Level 4: Do Not Travel                | Avoid all travel                     | Advises against all travel to the whole country
//
// A country's colour is the HIGHEST whole-country step (each column's `whole`)
// among the governments chosen for the colours; step 1, or no advice, is no
// colour. Where a government's advice is higher for only PART of a country
// (each column's `part`: the UK's named parts, the US's West Bank and Gaza,
// Canada's subdivisions), the app has no outline of that part: the country
// keeps its whole-country colour and gets thin diagonal stripes in the part's
// colour. Never the whole country at a part's level, never a made-up region.
// Canada's "regional advisories" carry no level in its feed: no stripes.

import { LOADING_WORDS } from "./advisorylogic";
import { countriesWords } from "./countrylogic";
import type { CountriesState } from "./countrylogic";
import type { Look } from "./globelogic";
import { ADVISORY_GOVS } from "./protocol";
import type { AdvisoryGov, AdvisoryGovInfo, AdvisoryRow, Layers, Settings, State } from "./protocol";

export type TintStep = 2 | 3 | 4;
/** The colours drawn: the panel's own on the dark looks, deeper ones on the light looks (where yellow fades). */
export type TintSet = "dark" | "light";

export const TINT_COLOURS: Record<TintSet, Record<TintStep, string>> = {
  // The panel's --advice-2..4 (styles.css), which are the News severity colours --news-1..3.
  dark: { 2: "#ffdd57", 3: "#ff8c2e", 4: "#ff4848" },
  light: { 2: "#e0b400", 3: "#e86a00", 4: "#d62828" },
};
/** Which set each look draws in (by look, not by the map's tone: Satellite's tone changes with the zoom, unannounced). */
export const TINT_SET_OF_LOOK: Record<Look, TintSet> = {
  ops: "dark", none: "dark", satellite: "light", terrain: "light", seabed: "light",
};
/** The colours' opacity per look: the map under them stays readable. */
export const TINT_OPACITY: Record<Look, number> = { ops: 0.30, satellite: 0.38, terrain: 0.38, seabed: 0.38, none: 0.32 };
/** The stripes' opacity per look. */
export const STRIPE_OPACITY: Record<Look, number> = { ops: 0.75, satellite: 0.85, terrain: 0.80, seabed: 0.80, none: 0.80 };

/** The polygon source of the map colours, and its two layers (ids start "countries-": the weather maps lie under them). */
export const AREA_SOURCE = "countries-areas";
export const TINT_FILL = "countries-tint";
export const TINT_STRIPES = "countries-tint-stripes";
export const TINT_LAYERS = [TINT_FILL, TINT_STRIPES] as const;
export const TINT_STEPS: readonly TintStep[] = [2, 3, 4];
/** The name of a step's stripes image in the map's style. */
export const STRIPE_IMAGE = (step: TintStep): string => `countries-stripes-${step}`;
/** The stripes' tile: 32 x 32 pixels at pixel ratio 2, a stripe 4 pixels wide every 16 (16 divides 32: no seam). */
export const STRIPE_SIZE = 32;
export const STRIPE_PERIOD = 16;
export const STRIPE_WIDTH = 4;
const NO_COLOUR = "rgba(0,0,0,0)";

/** One country's colour step and stripes step from the governments chosen (null: none). */
export function tintOf(row: AdvisoryRow, govs: readonly AdvisoryGov[]): { whole: TintStep | null; part: TintStep | null } {
  let whole = 0;
  let part = 0;
  for (const gov of govs) {
    const column = row.advice[gov];
    if (!column) continue;
    if (column.whole !== null && column.whole > whole) whole = column.whole;
    if (column.part !== null && column.part > part) part = column.part;
  }
  const colour = whole >= 2 ? whole as TintStep : null;
  const stripes = part >= 2 && part > Math.max(whole, 1) ? part as TintStep : null;
  return { whole: colour, part: stripes };
}

/** What the two map layers are given: their filters and data-driven paint, and what they colour (for the probe). */
export interface TintPaint {
  colour: unknown; pattern: unknown; colourFilter: unknown; stripeFilter: unknown;
  colourKeys: string[]; stripeKeys: string[];
  colours: Record<string, TintStep>; stripes: Record<string, TintStep>;
}

/**
 * The map colours of every row whose key has an outline (`keys`): a country with no outline of its own is never in
 * the colours, the stripes, the filters or the counts. One match expression over the keys (sorted, each once); a
 * constant where a match would have no pair.
 */
export function tintPaint(rows: readonly AdvisoryRow[], govs: readonly AdvisoryGov[], keys: ReadonlySet<string>,
  set: TintSet): TintPaint {
  const colours: Record<string, TintStep> = {};
  const stripes: Record<string, TintStep> = {};
  for (const row of rows) {
    if (!keys.has(row.key)) continue;
    const { whole, part } = tintOf(row, govs);
    if (whole !== null) colours[row.key] = whole;
    if (part !== null) stripes[row.key] = part;
  }
  const colourKeys = Object.keys(colours).sort();
  const stripeKeys = Object.keys(stripes).sort();
  const key = ["get", "key"];
  const colour = colourKeys.length
    ? ["match", key, ...colourKeys.flatMap((one) => [one, TINT_COLOURS[set][colours[one]!]]), NO_COLOUR] : NO_COLOUR;
  const pattern = stripeKeys.length
    ? ["match", key, ...stripeKeys.flatMap((one) => [one, STRIPE_IMAGE(stripes[one]!)]), STRIPE_IMAGE(4)]
    : STRIPE_IMAGE(4);
  return {
    colour, pattern, colourKeys, stripeKeys, colours, stripes,
    colourFilter: ["in", key, ["literal", colourKeys]], stripeFilter: ["in", key, ["literal", stripeKeys]],
  };
}

/** What the map was last given, as one string: the map is set again only when it changes (never on every rev). */
export function tintKey(paint: Pick<TintPaint, "colours" | "stripes">, set: TintSet): string {
  const sorted = (record: Record<string, TintStep>): [string, TintStep][] =>
    Object.keys(record).sort().map((one) => [one, record[one]!]);
  return JSON.stringify([sorted(paint.colours), sorted(paint.stripes), set]);
}

/**
 * A stripes tile, RGBA: a pixel is the colour (opaque) where (x + y) mod `period` < `width`, else fully clear. With
 * `period` dividing `size` the tile repeats without a seam.
 */
export function stripePixels(size: number, period: number, width: number, rgb: string): Uint8ClampedArray {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(rgb);
  const [r, g, b] = hex ? [1, 2, 3].map((at) => parseInt(hex[at]!, 16)) : [255, 255, 255];
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if ((x + y) % period >= width) continue;
      const at = (y * size + x) * 4;
      data[at] = r!;
      data[at + 1] = g!;
      data[at + 2] = b!;
      data[at + 3] = 255;
    }
  }
  return data;
}

/** The setting `advisories_tint_off`, checked: known governments, each once, at least one left in; else []. */
export function cleanTintOff(raw: unknown): AdvisoryGov[] {
  if (!Array.isArray(raw) || raw.length >= ADVISORY_GOVS.length) return [];
  const seen = new Set<string>();
  for (const one of raw) {
    if (typeof one !== "string" || !(ADVISORY_GOVS as readonly string[]).includes(one) || seen.has(one)) return [];
    seen.add(one);
  }
  return raw as AdvisoryGov[];
}

/** The governments the colours follow, in the panel's order. */
export function tintGovs(off: readonly AdvisoryGov[]): AdvisoryGov[] {
  return ADVISORY_GOVS.filter((gov) => !off.includes(gov));
}

/**
 * What one press of the switch changes: on, the setting and (when off) Country outlines in one save, then the Travel
 * advice layer when it is off (the colours need both); off, only the setting.
 */
export function tintSwitchPatch(turnOn: boolean, state: Pick<State, "layers" | "settings">):
  { settings: Partial<Settings>; layers: Partial<Layers> | null } {
  if (!turnOn) return { settings: { advisories_tint_on: false }, layers: null };
  const settings: Partial<Settings> = { advisories_tint_on: true };
  if (state.settings.countries !== true) settings.countries = true;
  return { settings, layers: state.layers.advisories === true ? null : { advisories: true } };
}

/** The map's line when the switch also switched something else on (null: nothing else was off). */
export function tintNote(before: { layer: boolean; countries: boolean }): string | null {
  if (before.layer && before.countries) return null;
  if (!before.layer && !before.countries) {
    return "Map colours on. Travel advice and Country outlines were switched on for them.";
  }
  return before.layer ? "Map colours on. Country outlines were switched on for them."
    : "Map colours on. Travel advice was switched on for them.";
}

/** The switch's state line (Settings; the panel button's tip): nothing while off, else why nothing, else the counts. */
export function tintStateWords(on: boolean, layerOn: boolean, countriesOn: boolean, countriesState: CountriesState,
  coloured: number, striped: number, loading: boolean): string {
  if (!on) return "";
  if (!layerOn) return "Shown while Travel advice is on.";
  if (!countriesOn) return "Shown while Country outlines are on.";
  if (countriesState !== "full" && countriesState !== "fake") return countriesWords(countriesState, 0);
  if (loading) return LOADING_WORDS;
  const first = `${coloured} ${coloured === 1 ? "country" : "countries"} coloured`;
  return `${first}, ${striped === 0 ? "none" : String(striped)} with stripes.`;
}

/** The legend's title, its stripes line and what it is not. */
export const LEGEND_TITLE = "Government travel advice";
export const STRIPES_WORDS = "Stripes: higher for part of the country — see the country card.";
export const NOT_MILITARY_WORDS = "Not a military alert or threat level.";
const STEP_WORDS: Record<1 | TintStep, string> = {
  1: "No colour: usual care, or no advice published", 2: "Take extra care",
  3: "Reconsider travel, or essential travel only", 4: "Do not travel",
};

/** One step's tooltip: each government's own words for it ("US: Level 3: Reconsider Travel. Canada: ..."). */
export function stepTip(step: 1 | TintStep, govs: readonly AdvisoryGovInfo[]): string {
  const said: string[] = [];
  for (const gov of ADVISORY_GOVS) {
    const info = govs.find((one) => one.id === gov);
    // The UK has no whole-country step 2: its step 2 is "travel to parts", drawn as stripes.
    if (!info || (gov === "uk" && step === 2)) continue;
    const words = info.levels[step - 1];
    said.push(`${info.name}: ${gov === "us" ? `Level ${step}: ` : ""}${words}.`);
  }
  return said.join(" ");
}

/** The legend's four steps, lowest first: plain words, and each government's own words as the tip. */
export function legendSteps(govs: readonly AdvisoryGovInfo[]): { step: 1 | TintStep; words: string; tip: string }[] {
  return ([1, 2, 3, 4] as const).map((step) => {
    const tip = stepTip(step, govs);
    return { step, words: STEP_WORDS[step], tip: tip ? `${STEP_WORDS[step]}. ${tip}` : STEP_WORDS[step] };
  });
}
