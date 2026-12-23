// The place bar's rules (docs/ARCHITECTURE.md, "The new look, stage R1"; DESIGN.md 5.1 and 5.3): the words for a
// place clicked or found, and where the bar stands at the bottom middle of the map. Pure: ui/placebar.ts measures
// the map and writes the bar; src/placepick.ts names the place.

/** A country as the countries' shapes name it (countries.ts, factsAt). */
export interface PickedCountry { key: string; cc: string | null; name: string }

/** Two decimals: about a kilometre, as the bar shows a place, not a spot. */
const hemisphere = (value: number, plus: string, minus: string): string => {
  const shown = Math.abs(value).toFixed(2);
  // (-0.001 is "0.00 N", never "0.00 S".)
  return `${shown} ${value < 0 && Number(shown) !== 0 ? minus : plus}`;
};

/** "48.86 N 2.35 E": two decimals, N or S, E or W, no minus sign. */
export function positionWords(lat: number, lon: number): string {
  return `${hemisphere(lat, "N", "S")} ${hemisphere(lon, "E", "W")}`;
}

/** "48.8600, 2.3500": what "Copy the position" puts on the clipboard (four decimals, about 10 m; minus for S and W). */
export function copyWords(lat: number, lon: number): string {
  return `${lat.toFixed(4)}, ${lon.toFixed(4)}`;
}

/**
 * The name the place bar gives a point clicked: its country ("France"); "At sea" where there is none and the place
 * lists are on this PC; nothing at all without them (the bar then shows the position alone).
 */
export function pickedName(country: PickedCountry | null, lists: boolean): string {
  if (country) return country.name;
  return lists ? "At sea" : "";
}

/** The place bar's widest and narrowest (pixels at the 13 px unit), and the gap from what stands beside it. */
export const BAR = { most: 640, least: 256, gap: 8 } as const;

/**
 * Where the place bar stands at the bottom middle of the map (DESIGN.md 5.3): centred in the span between what
 * stands at the bottom left (`leftTaken`: the weather card's right edge and 8 px, from the map's left; 0 while
 * none) and what stands at the bottom right (`rightTaken`: the map controls' width and 8 px on each side, or the
 * scale beside them, or more where a card there reaches down beside it), `min(640, span)` wide (times the scale),
 * never nearer than 8 px to the map's left edge. When that span is under 256 px the bar stands ABOVE the card at
 * the bottom left instead (`above`), in the whole map less what stands at the right at that height (`rightAbove`,
 * `rightTaken` when not given; at least 8 px). Pixels from the map's left.
 */
export function barSpan(input: { mapWidth: number; leftTaken: number; rightTaken: number; rightAbove?: number; scale: number }):
  { left: number; width: number; above: boolean } {
  const { mapWidth, scale } = input;
  const edge = BAR.gap * scale;
  const most = BAR.most * scale;
  const place = (from: number, right: number): { left: number; width: number } => {
    const span = Math.max(0, mapWidth - from - Math.max(edge, right));
    const width = Math.min(most, span);
    return { left: from + (span - width) / 2, width };
  };
  const beside = place(Math.max(edge, input.leftTaken), input.rightTaken);
  if (beside.width >= BAR.least * scale || input.leftTaken <= edge) return { ...beside, above: false };
  return { ...place(edge, input.rightAbove ?? input.rightTaken), above: true };
}

/** What may go behind the place bar's "More" when it is short of room, in the order it goes (DESIGN.md 5.1). */
export type BarPart = "news" | "weather" | "position";
export const BAR_DROPS: readonly BarPart[] = ["news", "weather", "position"];
/** The room the name keeps (pixels at the 13 px unit) for as long as a part can still go behind More instead. */
export const NAME_LEAST = 80;

/**
 * Which of the place bar's parts go behind "More" (DESIGN.md 5.1, "Its buttons, and which go first"): "News here",
 * then "Weather here", then the position's figures, each only while the bar is still short of room. The name is
 * cut with dots but keeps 80 px for as long as a part can still go instead. The card button (or Remove), "More"
 * and the cross never go (`kept`: their widths with their gaps). Widths in pixels; `room` is the bar's inside
 * width; `parts` holds only the parts shown now (each with its gap). "News here" while the map is too far out for
 * the area's news goes behind "More" whatever the room (`newsFar`): there its entry says why.
 */
export function barFit(input: {
  room: number; name: number; kept: number; parts: Partial<Record<BarPart, number>>; scale: number; newsFar?: boolean;
}): BarPart[] {
  const behind: BarPart[] = [];
  const parts = { ...input.parts };
  if (input.newsFar && parts.news !== undefined) {
    behind.push("news");
    delete parts.news;
  }
  let used = input.kept + Math.min(input.name, NAME_LEAST * input.scale)
    + Object.values(parts).reduce((sum, width) => sum + (width ?? 0), 0);
  for (const part of BAR_DROPS) {
    // (Half a pixel of slack: measured widths are fractions.)
    if (used <= input.room + 0.5) break;
    const width = parts[part];
    if (width === undefined) continue;
    behind.push(part);
    used -= width;
  }
  return behind;
}
