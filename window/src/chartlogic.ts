// The reckoning behind the chart of a market figure's past: no page. Kept
// apart so that it can be tested without a browser. See docs/ARCHITECTURE.md,
// "Markets", "History and the chart".
//
// The engine sends the history of one figure; it started at a service
// somebody else runs. The engine cleans it; this file checks it once more on
// arrival (cleanHistory), cuts the four ranges out of the one answer
// (cutRange, rangeState), and works out what the panel shows: the summary,
// the round values and dates of the axes, the points of the line, and the
// point under the crosshair.

import { changeText, numberText } from "./marketlogic";
import { dayWords, isHttps } from "./newslogic";

// ---------------------------------------------------------------- the ranges

export type RangeId = "1m" | "3m" | "1y" | "5y";
/** Narrowest first. */
export const RANGES: readonly RangeId[] = ["1m", "3m", "1y", "5y"];
/** How many days back from the last day each range reaches (both days counted in): the engine's numbers. */
export const RANGE_DAYS: Readonly<Record<RangeId, number>> = { "1m": 31, "3m": 92, "1y": 366, "5y": 1827 };
/** What the range buttons say. */
export const RANGE_WORDS: Readonly<Record<RangeId, string>> = { "1m": "1M", "3m": "3M", "1y": "1Y", "5y": "5Y" };
/** The range shown first. */
export const FIRST_RANGE: RangeId = "1y";

export const isRange = (value: unknown): value is RangeId => RANGES.includes(value as RangeId);

// ---------------------------------------------------------------- checking what arrives

/** One day of the history. `n` is the day counted from 1 January 1970 (UTC), for the arithmetic. */
export interface ChartPoint { day: string; n: number; value: number; }

/** The history of one figure as the page uses it. Everything in it is shown as plain text. */
export interface History {
  id: string; short: string; name: string; unit: string; decimals: number;
  /** Oldest first, one per day at most. */
  points: ChartPoint[];
  /** The oldest and newest day the engine holds for this figure, whatever the range; null with no points. */
  first: string | null; last: string | null;
  state: "ok" | "partial" | "none";
  stale: boolean;
  via: string;
  note: string | null;
  credit: string;
  /** https only, or null for plain words. */
  link: string | null;
}

export const POINTS_AT_MOST = 2500;
const ID = /^[a-z0-9-]{1,24}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;

const line = (value: unknown, atMost: number): string =>
  (typeof value === "string" ? value : "").slice(0, atMost).replace(/\s+/g, " ").trim();

/** The day number of a real YYYY-MM-DD, or null. */
export function dayNumber(value: unknown): number | null {
  if (typeof value !== "string" || !DATE.test(value)) return null;
  const at = Date.parse(`${value}T00:00:00Z`);
  if (Number.isNaN(at) || new Date(at).toISOString().slice(0, 10) !== value) return null;
  return Math.round(at / DAY_MS);
}

/** The YYYY-MM-DD of a day number. */
export function dayOf(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The history of the figure `id` as the page uses it, or null for an answer
 * that is not one (another figure's, or no answer at all). Points that are not
 * a real day with a finite number are left out; they are put in order, and a
 * second point of the same day is not taken.
 */
export function cleanHistory(raw: unknown, id: string): History | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  if (typeof given.id !== "string" || !ID.test(given.id) || given.id !== id) return null;
  const decimals = typeof given.decimals === "number" && Number.isInteger(given.decimals)
    && given.decimals >= 0 && given.decimals <= 4 ? given.decimals : 2;
  const taken: ChartPoint[] = [];
  const sent = Array.isArray(given.points) ? given.points : [];
  for (const one of sent.slice(-POINTS_AT_MOST)) {
    if (!Array.isArray(one) || one.length < 2) continue;
    const [day, value] = one as unknown[];
    const n = dayNumber(day);
    if (n === null || typeof value !== "number" || !Number.isFinite(value)) continue;
    taken.push({ day: day as string, n, value });
  }
  // In order, the first one of a day standing (a stable sort keeps the order they came in).
  taken.sort((a, b) => a.n - b.n);
  const points = taken.filter((point, index) => index === 0 || point.n !== taken[index - 1]!.n);
  const firstPoint = points[0], lastPoint = points.at(-1);
  const firstSent = dayNumber(given.first);
  const first = !firstPoint ? null
    : firstSent !== null && firstSent <= firstPoint.n ? (given.first as string) : firstPoint.day;
  const short = line(given.short, 12) || given.id;
  return {
    id: given.id, short,
    name: line(given.name, 120) || short,
    unit: line(given.unit, 16), decimals, points, first,
    // The chart ends where its points do.
    last: lastPoint ? lastPoint.day : null,
    state: !points.length ? "none" : given.state === "partial" ? "partial" : "ok",
    stale: given.stale === true,
    via: line(given.via, 24),
    note: line(given.note, 240) || null,
    credit: line(given.credit, 240) || line(given.source, 60),
    link: isHttps(given.credit_link) ? given.credit_link : null,
  };
}

// ---------------------------------------------------------------- the ranges cut out of it

/** The first day a range covers, as a day number: the last day minus the range's days. Null with no points. */
export function rangeStart(history: Pick<History, "points">, range: RangeId): number | null {
  const last = history.points.at(-1);
  return last ? last.n - RANGE_DAYS[range] : null;
}

/** The points of one range: from the last day minus the range's days up to the last day, both counted in. */
export function cutRange(history: Pick<History, "points">, range: RangeId): ChartPoint[] {
  const from = rangeStart(history, range);
  if (from === null) return [];
  // The points are in order: the range is the tail from the first one on or after `from`.
  let low = 0, high = history.points.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (history.points[middle]!.n < from) low = middle + 1;
    else high = middle;
  }
  return history.points.slice(low);
}

export interface RangeState {
  state: "full" | "partial" | "disabled";
  /** Why it cannot be chosen; null unless disabled. */
  reason: string | null;
  /** For a range shown in part: "Figures from 23 Oct 2026 only"; null otherwise. */
  partial: string | null;
  count: number;
}

/**
 * For each range whether it can be shown, and whether in full or in part. A
 * range that would show exactly the points of the next smaller one (nothing
 * earlier exists) cannot be chosen; nor can one with fewer than 2 points,
 * except 1M while the whole history has 2.
 */
export function rangeState(history: Pick<History, "points" | "first">): Record<RangeId, RangeState> {
  const states = {} as Record<RangeId, RangeState>;
  const firstN = history.first === null ? null : dayNumber(history.first);
  const firstWords = history.first === null ? "" : dayWords(history.first, true);
  let before = -1;
  for (const range of RANGES) {
    const count = cutRange(history, range).length;
    const from = rangeStart(history, range);
    let state: RangeState;
    if (count < 2 && !(range === "1m" && history.points.length >= 2)) {
      state = { state: "disabled", reason: "Not enough figures to draw", partial: null, count };
    } else if (range !== "1m" && count === before) {
      state = { state: "disabled", reason: `No figures before ${firstWords}`, partial: null, count };
    } else if (firstN !== null && from !== null && firstN > from) {
      state = { state: "partial", reason: null, partial: `Figures from ${firstWords} only`, count };
    } else {
      state = { state: "full", reason: null, partial: null, count };
    }
    states[range] = state;
    before = count;
  }
  return states;
}

/** The range to show when `wanted` is asked for: it, or else the widest narrower one that can be, or else any that can. */
export function rangeShown(states: Record<RangeId, RangeState>, wanted: RangeId): RangeId | null {
  const at = RANGES.indexOf(wanted);
  for (let index = at; index >= 0; index--) if (states[RANGES[index]!].state !== "disabled") return RANGES[index]!;
  for (let index = at + 1; index < RANGES.length; index++) if (states[RANGES[index]!].state !== "disabled") return RANGES[index]!;
  return null;
}

// ---------------------------------------------------------------- the summary

export type ChartDirection = "up" | "down" | "flat";

export interface Summary {
  last: ChartPoint;
  /** The difference of the first and last values as shown, rounded to the figure's places. */
  change: number;
  /** In per cent, from the values as sent, two places; null when the first value is 0. */
  changePct: number | null;
  dir: ChartDirection;
  since: ChartPoint;
  /** The earliest day of the highest and of the lowest value. */
  high: ChartPoint; low: ChartPoint;
}

const roundTo = (value: number, decimals: number): number => {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
};

/** Last value, change over the range, high and low; null with no points. */
export function summary(points: readonly ChartPoint[], decimals: number): Summary | null {
  const first = points[0], last = points.at(-1);
  if (!first || !last) return null;
  let high = first, low = first;
  for (const point of points) {
    if (point.value > high.value) high = point;
    if (point.value < low.value) low = point;
  }
  const change = roundTo(roundTo(last.value, decimals) - roundTo(first.value, decimals), decimals) || 0;
  const changePct = first.value === 0 ? null : roundTo(((last.value - first.value) / first.value) * 100, 2);
  return {
    last, change, changePct: change === 0 ? 0 : changePct,
    dir: change > 0 ? "up" : change < 0 ? "down" : "flat",
    since: first, high, low,
  };
}

/** ["+3.20 (+3.61 %)", "since 25 Nov 2025"], or ["unchanged", "since 25 Nov 2025"]: the change, and since when. */
export function changeWords(made: Summary, decimals: number): [string, string] {
  return [changeText({ change: made.change, change_pct: made.changePct, decimals }), `since ${dayWords(made.since.day, true)}`];
}

/** "24 Nov 2026: 91.80 USD/bbl": the readout of a point. */
export function pointWords(point: ChartPoint, decimals: number, unit: string): string {
  return `${dayWords(point.day, true)}: ${`${numberText(point.value, decimals)} ${unit}`.trim()}`;
}

// ---------------------------------------------------------------- the axes

export interface ValueTicks {
  /** The bottom and top of the drawing: round values. */
  low: number; high: number;
  values: number[];
  /** How many places their labels are written with: never more than the figure's. */
  places: number;
}

/** How many places a step needs to be written exactly. */
function placesOf(step: number): number {
  for (let places = 0; places < 10; places++) {
    if (Math.abs(Math.round(step * 10 ** places) - step * 10 ** places) < 1e-6) return places;
  }
  return 10;
}

/**
 * The round values of the horizontal gridlines: 4 to 6 lines that take in
 * every value from `low` to `high`, at steps of 1, 2, 2.5 or 5 times a power
 * of ten, written with no more places than the figure's own. A step of 2
 * times a power of ten may start half a step over (50, 70, 90 ...) when that
 * leaves less empty room: each line is then still on a multiple of the power
 * of ten.
 */
export function valueTicks(low: number, high: number, decimals: number): ValueTicks {
  if (!Number.isFinite(low) || !Number.isFinite(high)) return { low: 0, high: 1, values: [0, 1], places: 0 };
  if (high < low) [low, high] = [high, low];
  const smallest = 10 ** -decimals;
  if (high - low < smallest) {
    // A flat line: a little room above and below it.
    const pad = Math.max(smallest, Math.abs(high) * 0.01);
    low -= pad;
    high += pad;
  }
  const span = high - low;
  const power = Math.floor(Math.log10(span));
  let chosen: ValueTicks | null = null;
  for (let exponent = power - 2; exponent <= power + 1 && !chosen; exponent++) {
    for (const times of [1, 2, 2.5, 5]) {
      const step = roundTo(times * 10 ** exponent, 12);
      const places = placesOf(step);
      if (step < smallest - 1e-12 || places > decimals) continue;
      const bottom = Math.floor(low / step + 1e-9) * step, top = Math.ceil(high / step - 1e-9) * step;
      const count = Math.round((top - bottom) / step) + 1;
      if (count > 6) continue;
      const values = Array.from({ length: count }, (_, index) => roundTo(bottom + index * step, places));
      chosen = { low: values[0]!, high: values.at(-1)!, values, places };
      // A step of 2, 20, 0.02 ... may also sit half a step over (50, 70, 90 rather than 40, 60, 80):
      // still round values, and taken when it leaves less empty room under or over the line.
      if (times === 2) {
        const half = step / 2;
        const shiftedBottom = Math.floor((low - half) / step + 1e-9) * step + half;
        const shiftedTop = Math.ceil((high - half) / step - 1e-9) * step + half;
        const shiftedCount = Math.round((shiftedTop - shiftedBottom) / step) + 1;
        if (shiftedTop - shiftedBottom < top - bottom - 1e-9 && shiftedCount >= Math.min(4, count)
          && !(low >= 0 && shiftedBottom < 0)) {
          const shifted = Array.from({ length: shiftedCount }, (_, index) => roundTo(shiftedBottom + index * step, places));
          chosen = { low: shifted[0]!, high: shifted.at(-1)!, values: shifted, places };
        }
      }
      break;
    }
  }
  return chosen ?? { low, high, values: [low, high], places: decimals };
}

export interface DayTick { n: number; label: string; }

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * The dates along the bottom: 3 to 6 of them (fewer when `atMost` says the
 * room is narrow), each on a round day inside `from`..`to` (day numbers). Day
 * and month up to 3M ("24 Nov"), month and year for 1Y ("Mar 2026"), years for
 * 5Y ("2024"). Chosen by the days the line covers, not by the button pressed:
 * a range shown in part gets the dates its own length needs.
 */
export function dayTicks(from: number, to: number, atMost = 6): DayTick[] {
  const span = to - from;
  const kind = span <= 45 ? "weeks" : span <= 120 ? "halves" : span <= 1000 ? "months" : "years";
  const most = Math.max(2, Math.min(6, Math.floor(atMost)));
  const candidates: DayTick[] = [];
  const date = (n: number): Date => new Date(n * DAY_MS);
  const nOf = (year: number, month: number, day: number): number => Math.round(Date.UTC(year, month, day) / DAY_MS);
  if (kind === "weeks") {
    // Mondays.
    for (let n = from; n <= to; n++) {
      if (date(n).getUTCDay() === 1) candidates.push({ n, label: dayWords(dayOf(n)) });
    }
  } else if (kind === "halves") {
    // The 1st and the 15th of each month.
    for (let n = from; n <= to; n++) {
      const day = date(n).getUTCDate();
      if (day === 1 || day === 15) candidates.push({ n, label: dayWords(dayOf(n)) });
    }
  } else if (kind === "months") {
    const start = date(from);
    for (let year = start.getUTCFullYear(), month = start.getUTCMonth(); ; month++) {
      const n = nOf(year, month, 1);
      if (n > to) break;
      const at = date(n);
      if (n >= from) candidates.push({ n, label: `${MONTHS[at.getUTCMonth()]} ${at.getUTCFullYear()}` });
    }
  } else {
    for (let year = date(from).getUTCFullYear(); ; year++) {
      const n = nOf(year, 0, 1);
      if (n > to) break;
      if (n >= from) candidates.push({ n, label: String(year) });
    }
  }
  if (candidates.length <= most) return candidates;
  // Every k-th, on round ones: every 2nd or 3rd month counted from January, every other Monday, and so on.
  // Months stop at 12 (from there on only the Januaries are left, however large k grows).
  const last = kind === "months" ? Math.min(12, candidates.length) : candidates.length;
  let fewest = candidates;
  for (let every = 2; every <= last; every++) {
    const keep = candidates.filter((tick, index) => {
      if (kind === "months") return date(tick.n).getUTCMonth() % every === 0;
      if (kind === "years") return date(tick.n).getUTCFullYear() % every === 0;
      return index % every === 0;
    });
    if (keep.length <= most && keep.length >= 2) return keep;
    if (keep.length < 2) return candidates.filter((_, index) => index % every === 0).slice(0, most);
    if (keep.length < fewest.length) fewest = keep;
  }
  // Still too many (three New Years where only two fit): every k-th of the roundest ones found.
  const step = Math.ceil(fewest.length / most);
  return fewest.filter((_, index) => index % step === 0).slice(0, most);
}

// ---------------------------------------------------------------- the line

/** Where the days and values go: a box in pixels and what it shows. */
export interface Frame {
  left: number; top: number; width: number; height: number;
  fromN: number; toN: number; low: number; high: number;
}

export const xOf = (frame: Frame, n: number): number =>
  frame.left + (frame.toN === frame.fromN ? frame.width / 2 : ((n - frame.fromN) / (frame.toN - frame.fromN)) * frame.width);
export const yOf = (frame: Frame, value: number): number =>
  frame.top + (frame.high === frame.low ? frame.height / 2 : ((frame.high - value) / (frame.high - frame.low)) * frame.height);

/**
 * The points of the line: at most two per pixel column, the lowest and the
 * highest of the days that fall in it, in the order of their days, so that a
 * spike stays a spike however many points there are. The first and last
 * points are always kept.
 */
export function thin(points: readonly ChartPoint[], frame: Frame): ChartPoint[] {
  if (points.length <= Math.max(2, frame.width * 2)) return [...points];
  const kept: ChartPoint[] = [];
  let column = Number.NaN, low: ChartPoint | null = null, high: ChartPoint | null = null;
  const flush = (): void => {
    if (!low || !high) return;
    if (low === high) kept.push(low);
    else if (low.n < high.n) kept.push(low, high);
    else kept.push(high, low);
  };
  for (const point of points) {
    const at = Math.floor(xOf(frame, point.n));
    if (at !== column) {
      flush();
      column = at;
      low = high = point;
      continue;
    }
    if (point.value < low!.value) low = point;
    if (point.value > high!.value) high = point;
  }
  flush();
  const first = points[0]!, last = points.at(-1)!;
  if (kept[0] !== first) kept.unshift(first);
  if (kept.at(-1) !== last) kept.push(last);
  return kept;
}

/** The SVG path of the line through these points ("M x y L x y ..."), to a tenth of a pixel. */
export function pathOf(points: readonly ChartPoint[], frame: Frame): string {
  return points.map((point, index) =>
    `${index ? "L" : "M"}${xOf(frame, point.n).toFixed(1)} ${yOf(frame, point.value).toFixed(1)}`).join(" ");
}

/** The index of the point whose day is nearest the pixel column `x`; -1 with no points. On a tie, the earlier day. */
export function nearestIndex(points: readonly ChartPoint[], frame: Frame, x: number): number {
  if (!points.length) return -1;
  const n = frame.toN === frame.fromN ? frame.fromN
    : frame.fromN + ((x - frame.left) / frame.width) * (frame.toN - frame.fromN);
  let low = 0, high = points.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (points[middle]!.n < n) low = middle + 1;
    else high = middle;
  }
  // `low` is the first point on or after n: it, or the one before it.
  if (low > 0 && n - points[low - 1]!.n <= points[low]!.n - n) return low - 1;
  return low;
}

/** Where the crosshair goes for a key on the plot, from `at` among `count` points; null for any other key. */
export function stepFor(key: string, at: number, count: number): number | null {
  if (count <= 0) return null;
  const tenth = Math.max(1, Math.round(count / 10));
  const to = key === "ArrowLeft" || key === "ArrowDown" ? at - 1
    : key === "ArrowRight" || key === "ArrowUp" ? at + 1
      : key === "PageDown" ? at - tenth
        : key === "PageUp" ? at + tenth
          : key === "Home" ? 0
            : key === "End" ? count - 1 : null;
  return to === null ? null : Math.max(0, Math.min(count - 1, to));
}
