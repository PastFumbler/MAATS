// The parts of the markets ribbon that are plain reckoning: no page. Kept
// apart so that they can be tested without a browser. See
// docs/ARCHITECTURE.md, "Markets".
//
// Everything the engine sends about the markets started at a service somebody
// else runs. The engine cleans it; this file checks it once more on arrival.
// No figure is live: every one carries the day it is for, and the words made
// here always say that day.

import { dayWords, isHttps, summariseNews } from "./newslogic";
import type { NewsSummary } from "./newslogic";
import type { Figure, SourceStatus } from "./protocol";

// ---------------------------------------------------------------- checking what arrives

const ID = /^[a-z0-9-]{1,24}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const AGES: readonly string[] = ["new", "days", "old"];
export const FIGURES_AT_MOST = 24;
const SHORT_AT_MOST = 12;

const line = (value: unknown, atMost: number): string =>
  (typeof value === "string" ? value : "").slice(0, atMost).replace(/\s+/g, " ").trim();
const finite = (value: unknown): number | null =>
  (typeof value === "number" && Number.isFinite(value) ? value : null);

/** A day that exists, written YYYY-MM-DD. */
function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !DATE.test(value)) return false;
  const at = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
}

function roundTo(value: number, decimals: number): number {
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

/** One figure as the page uses it, or null for something that is not a figure at all. */
export function cleanFigure(raw: unknown): Figure | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  const value = finite(given.value);
  if (typeof given.id !== "string" || !ID.test(given.id) || value === null || !isDay(given.date)
    || !AGES.includes(given.age as string)) return null;
  const decimals = typeof given.decimals === "number" && Number.isInteger(given.decimals)
    && given.decimals >= 0 && given.decimals <= 4 ? given.decimals : 2;
  const previous = finite(given.previous);
  // Without an earlier figure there is no change, whatever was sent.
  const change = previous === null ? null : finite(given.change) ?? roundTo(value - previous, decimals);
  const ageDays = finite(given.age_days);
  return {
    id: given.id,
    short: line(given.short, SHORT_AT_MOST) || given.id,
    name: line(given.name, 120) || line(given.short, SHORT_AT_MOST) || given.id,
    group: given.group === "currency" ? "currency" : "energy",
    value, unit: line(given.unit, 16), decimals,
    previous, previous_date: previous !== null && isDay(given.previous_date) ? given.previous_date : null,
    change, change_pct: change === null ? null : finite(given.change_pct),
    date: given.date,
    age_days: ageDays === null ? 0 : Math.max(0, Math.floor(ageDays)),
    age: given.age as Figure["age"],
    credit: line(given.credit, 240),
    credit_link: isHttps(given.credit_link) ? given.credit_link : null,
    source: line(given.source, 60), source_id: line(given.source_id, 40),
    note: line(given.note, 240) || null,
  };
}

/** The figures of a message or an answer: what is no figure is left out, and so is a second one of the same id. */
export function cleanFigures(raw: unknown): Figure[] {
  const figures: Figure[] = [];
  const seen = new Set<string>();
  for (const one of Array.isArray(raw) ? raw : []) {
    if (figures.length >= FIGURES_AT_MOST) break;
    const figure = cleanFigure(one);
    if (!figure || seen.has(figure.id)) continue;
    seen.add(figure.id);
    figures.push(figure);
  }
  return figures;
}

// ---------------------------------------------------------------- words and figures

export type Direction = "up" | "down" | "flat" | "none";

/** Which way a figure went since the one before; "none" when there is no earlier figure. */
export function directionOf(figure: Pick<Figure, "change">): Direction {
  if (figure.change === null) return "none";
  return figure.change > 0 ? "up" : figure.change < 0 ? "down" : "flat";
}

/** "80.25": a figure with its own number of places. */
export function numberText(value: number, decimals: number): string {
  return value.toFixed(decimals);
}

/** "+0.35", "-0.90", "0.00": a change with its sign. */
function signed(value: number, decimals: number): string {
  const text = Math.abs(value).toFixed(decimals);
  // (A change too small to show at these places is written without a sign.)
  if (Number(text) === 0) return text;
  return `${value > 0 ? "+" : "-"}${text}`;
}

/** The arrows of the ribbon: a shape and a sign, never colour alone. */
export const ARROWS: Record<Direction, string> = { up: "▲", down: "▼", flat: "=", none: "" };

/** What a figure that did not move says after its equals sign (not "0.00", which reads as a figure). */
export const UNCHANGED = "unchanged";

/** What stands after the arrow: "+0.35 (+0.44 %)", "-0.90 (-1.17 %)", "unchanged", or nothing. */
export function changeText(figure: Pick<Figure, "change" | "change_pct" | "decimals">): string {
  if (figure.change === null) return "";
  if (figure.change === 0) return UNCHANGED;
  const moved = signed(figure.change, figure.decimals);
  if (figure.change_pct === null) return moved;
  return `${moved} (${signed(figure.change_pct, 2)} %)`;
}

/**
 * Whether the unit is written beside the figure on the ribbon. It is left out
 * where the short name already says it ("USD/EUR 0.9200", not "USD/EUR 0.9200
 * EUR"); the card always gives it.
 */
export function unitShown(figure: Pick<Figure, "short" | "unit">): boolean {
  return figure.unit !== "" && !figure.short.toLowerCase().includes(figure.unit.toLowerCase());
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
  "October", "November", "December"];

/** "24 Nov" on the ribbon; "24 Nov 2025" when the figure is not of this year. `today` as YYYY-MM-DD. */
export function dateShort(date: string, today: string): string {
  return dayWords(date, date.slice(0, 4) !== today.slice(0, 4));
}

/** "24 November", or "24 November 2026" with the year. */
export function dateLong(date: string, withYear = true): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const month = parts ? MONTHS[Number(parts[2]) - 1] : undefined;
  if (!parts || !month) return date;
  return `${Number(parts[3])} ${month}${withYear ? ` ${parts[1]}` : ""}`;
}

/** Today's date as the window knows it, in UTC like the engine's ages. */
export function todayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

const UNIT_WORDS: Record<string, string> = {
  "USD/bbl": "US dollars a barrel",
  "USD/MMBtu": "US dollars per million British thermal units",
  "USD/gal": "US dollars a gallon",
  "EUR": "euros for one US dollar",
  "GBP": "British pounds for one US dollar",
  "JPY": "Japanese yen for one US dollar",
  "CNY": "Chinese yuan for one US dollar",
  "index": "index points",
};

const daysApart = (earlier: string, later: string): number =>
  Math.round((Date.parse(`${later}T00:00:00Z`) - Date.parse(`${earlier}T00:00:00Z`)) / 86400000);

/**
 * A figure in words, for a screen reader: "Brent, 80.25 US dollars a barrel,
 * up 0.35 since the day before, figure of 24 November".
 */
export function spoken(figure: Figure, today: string): string {
  const unit = UNIT_WORDS[figure.unit] ?? figure.unit;
  const parts = [figure.short, `${numberText(figure.value, figure.decimals)} ${unit}`.trim()];
  const direction = directionOf(figure);
  if (direction !== "none") {
    const since = figure.previous_date === null ? "since the figure before"
      : daysApart(figure.previous_date, figure.date) === 1 ? "since the day before"
        : `since ${dateLong(figure.previous_date, figure.previous_date.slice(0, 4) !== today.slice(0, 4))}`;
    parts.push(direction === "flat" ? `unchanged ${since}`
      : `${direction} ${numberText(Math.abs(figure.change ?? 0), figure.decimals)} ${since}`);
  }
  parts.push(`figure of ${dateLong(figure.date, figure.date.slice(0, 4) !== today.slice(0, 4))}`);
  if (figure.age === "old") parts.push("older than usual");
  return parts.join(", ");
}

const daysAgo = (days: number): string => (days === 1 ? "1 day ago" : `${days} days ago`);

/** The lines of a figure's card. Every one is plain text. */
export interface CardWords {
  name: string; value: string; date: string; previous: string;
  /** Null: the card has no note line. */
  note: string | null;
  credit: string;
  /** Where the credit links to: https, or null for plain words. */
  link: string | null;
}

export function cardWords(figure: Figure): CardWords {
  let date = `Figure of ${dateLong(figure.date)}`;
  // A figure of today's or yesterday's is what a daily figure is; an older one says how old.
  if (figure.age !== "new") date += `, ${daysAgo(figure.age_days)}`;
  if (figure.age === "old") date += ". Later than this source usually runs";
  const previous = figure.previous === null ? "No earlier figure"
    : `Before: ${numberText(figure.previous, figure.decimals)}`
      + (figure.previous_date ? ` on ${dateLong(figure.previous_date)}` : "");
  return {
    name: figure.name,
    value: `${numberText(figure.value, figure.decimals)} ${figure.unit}`.trim(),
    date, previous, note: figure.note,
    credit: figure.credit || figure.source,
    link: figure.credit_link,
  };
}

// ---------------------------------------------------------------- the ribbon

/** The ticker's pace: slow enough to read a figure as it passes. */
export const TICKER_PIXELS_A_SECOND = 40;

/** How long one round of the ticker takes, for figures that are this many pixels wide together. */
export function tickerSeconds(width: number): number {
  return Math.max(1, width / TICKER_PIXELS_A_SECOND);
}

/**
 * Whether the ticker runs: only when the figures do not fit, and never for
 * someone who asked their PC for less motion.
 */
export function tickerRuns(figuresWidth: number, roomWidth: number, reducedMotion: boolean): boolean {
  return !reducedMotion && roomWidth > 0 && figuresWidth > roomWidth + 0.5;
}

/**
 * How far into its round (in pixels moved) the ticker must be so that a figure
 * standing `left` pixels along the list, `width` wide, is wholly in sight;
 * `moved` is how far it is now. Given back unchanged when the figure already is.
 */
export function tickerShiftFor(left: number, width: number, moved: number, roomWidth: number, round: number): number {
  const at = left - moved;
  if (at >= 0 && at + width <= roomWidth) return moved;
  // Its copy, one round further along, may be the one in sight.
  if (at + round >= 0 && at + round + width <= roomWidth) return moved;
  // Otherwise it is put at the left end, with a little air before it.
  return Math.max(0, Math.min(left - 8, round));
}

/**
 * Where in its round (in pixels moved, from 0 up to the round) the ticker is
 * after the wheel pushed it `by` pixels: forwards or backwards, round and round.
 */
export function tickerPushed(moved: number, by: number, round: number): number {
  if (!(round > 0) || !Number.isFinite(moved) || !Number.isFinite(by)) return 0;
  return (((moved + by) % round) + round) % round;
}

/** What the ribbon says in place of the figures while it has none. */
export function emptyWords(rev: number, sources: readonly SourceStatus[]): string {
  const waiting = rev < 1 || sources.some((source) => source.kind === "markets" && source.state === "connecting");
  return waiting ? "Fetching the market figures" : "No market figures at the moment";
}

const marketsOf = (sources: readonly SourceStatus[]): SourceStatus[] =>
  sources.filter((source) => source.kind === "markets");

/**
 * The line that keeps the acknowledgment in sight beside the figures:
 * "Sources: U.S. EIA, ECB (recalculated), Federal Reserve". Each source that holds figures
 * by its short credit; where none gives one (made-up figures), the name the
 * figures themselves carry. Empty when there is nobody to name.
 */
export function sourcesLine(sources: readonly SourceStatus[], figures: readonly Figure[]): string {
  let names = marketsOf(sources).filter((source) => source.state !== "off" && source.count > 0 && source.credit)
    .map((source) => source.credit);
  if (!names.length) names = figures.map((figure) => figure.source).filter(Boolean);
  const once = [...new Set(names)];
  return once.length ? `Sources: ${once.join(", ")}` : "";
}

/** Sums the markets sources up for the one "Markets" light, as the news sources are. */
export function summariseMarkets(sources: readonly SourceStatus[]): NewsSummary {
  return summariseNews(marketsOf(sources));
}

/** What the Markets switch says under its name while it is on. */
export function switchWords(held: number, sources: readonly SourceStatus[]): string {
  const waiting = marketsOf(sources).some((source) => source.state === "connecting");
  return held === 0 && waiting ? "loading" : String(held);
}
