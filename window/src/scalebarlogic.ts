// The map's scale bar (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 5.1, the Map controls slot): the
// longest round distance (1, 2 or 5 times a power of ten) that fits in the room given, in the user's units, and
// how many pixels it is long. Pure: src/mapcontrols.ts measures the map and writes the bar.

/** The units the Settings panel offers (Settings, Units). */
export type ScaleUnits = "metric" | "nautical" | "imperial";

const METRES_IN = { km: 1000, nm: 1852, mi: 1609.344, ft: 0.3048, m: 1 } as const;

/** The largest 1, 2 or 5 times a power of ten that is not above `most` (0 when nothing fits). */
export function roundDown(most: number): number {
  if (!(most > 0) || !Number.isFinite(most)) return 0;
  // (A hair under a round figure is that figure: 999.9999999 is 1,000 to the eye.)
  const room = most * (1 + 1e-9);
  const power = 10 ** Math.floor(Math.log10(room));
  const lead = room / power;
  const step = lead >= 5 ? 5 : lead >= 2 ? 2 : 1;
  return Number((step * power).toPrecision(12));
}

/** "2,000", "500", "0.5". */
function figure(value: number): string {
  return value.toLocaleString("en-US", { maximumFractionDigits: 3 });
}

/**
 * The scale bar for `metresPerPixel` at the map's middle row and at most `mostPx` pixels: its length in pixels
 * and its words ("500 m", "2 km", "2,000 km", "5 nm", "1 mi", "1,000 ft"). Metric below 1 km in metres; nautical
 * in nautical miles (below 1 nm in metres); imperial in miles (below 1 mi in feet). Nothing to show: 0 and "".
 */
export function scaleBar(metresPerPixel: number, mostPx: number, units: ScaleUnits): { px: number; words: string } {
  if (!(metresPerPixel > 0) || !(mostPx > 0) || !Number.isFinite(metresPerPixel)) return { px: 0, words: "" };
  const metres = metresPerPixel * mostPx;
  const big = units === "nautical" ? "nm" : units === "imperial" ? "mi" : "km";
  const small = units === "imperial" ? "ft" : "m";
  const unit = metres >= METRES_IN[big] ? big : small;
  const value = roundDown(metres / METRES_IN[unit]);
  if (value === 0) return { px: 0, words: "" };
  return { px: (value * METRES_IN[unit]) / metresPerPixel, words: `${figure(value)} ${unit}` };
}
