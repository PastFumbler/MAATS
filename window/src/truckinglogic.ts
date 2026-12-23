// US trucking in the News tab (docs/ARCHITECTURE.md, "US trucking news"): the words and the rules of the one block
// #newspanel-trucking (ui/trucking.ts draws it). Nothing here touches the page.
//
// The engine sends the US trucking sources' items (GET /api/news?group=trucking) and the weekly US diesel price at the
// pump, in a market figure's shape. Everything is untrusted: cleanTrucking keeps only what can be shown, and the
// block puts it on the page as plain text. A press story is a headline with its publisher and age; the window never
// holds an article's address (an item opens by its id).

import { cleanFigure, dateLong } from "./marketlogic";
import { cleanRows, dayWords } from "./newslogic";
import type { Figure, NewsRow, SourceStatus } from "./protocol";
import { TRUCKING_NEWS } from "./settingslogic";

export const TITLE_WORDS = "US trucking";
export const FOLD_TIP = "Show the newest US trucking stories";
export const LOADING_WORDS = "Looking for US trucking news…";
export const EMPTY_WORDS = "No US trucking stories at present.";
export const FAILED_WORDS = "The engine did not answer. It will try again.";
/** A later ask failed while stories (or the diesel price) are held: they stay, with this under the heading. */
export const STALE_WORDS = "The engine did not answer, so this may be out of date. It will try again.";
export const DIESEL_MISSING_WORDS = "US diesel price: not available at present.";
export const OLD_WORDS = " (no newer figure from EIA yet)";
/** Rows shown before "Show all". */
export const ROWS_FIRST = 8;
/** Rows asked for at most. */
export const ROWS_ASKED = 40;
/** The block reads again at most this often while the news changes. */
export const REFRESH_MS = 5000;
/** ... and this long after an answer that came while the engine had not started the layer yet. */
export const RETRY_MS = 4000;

/** The sources of the diesel line; the others give stories. */
const DIESEL_IDS: readonly string[] = ["diesel-retail", "fake-diesel"];
/** How the note names a source of stories. */
const STORY_NAMES: Record<string, string> = {
  "press-land-line": "Land Line", fmcsa: "FMCSA rules (Federal Register)", "fake-trucking": "Test US trucking",
};

export interface Trucking {
  on: boolean; rev: number; total: number; rows: NewsRow[];
  /** The weekly US diesel price; null while its source is off, or when there is none to believe. */
  diesel: Figure | null;
}

/** The engine's answer, checked; null for anything that is not the US trucking answer at all. */
export function cleanTrucking(raw: unknown): Trucking | null {
  if (typeof raw !== "object" || raw === null) return null;
  const given = raw as Record<string, unknown>;
  if (given.group !== "trucking" || typeof given.on !== "boolean") return null;
  const rev = typeof given.rev === "number" && Number.isFinite(given.rev) ? given.rev : 0;
  const rows = given.on ? cleanRows(given.items) : [];
  const total = typeof given.total === "number" && Number.isInteger(given.total) && given.total >= rows.length
    ? given.total : rows.length;
  const figure = given.on ? cleanFigure(given.diesel) : null;
  // A diesel figure is dollars a gallon with its week; anything else is not shown.
  const diesel = figure && figure.value > 0 && figure.unit === "USD a gallon" ? figure : null;
  return { on: given.on, rev, total, rows, diesel };
}

/** Which of the US trucking sources are switched on, by the settings as the engine holds them. */
export interface TruckingOn { stories: string[]; diesel: boolean; }

export function truckingOn(sources: readonly SourceStatus[] | undefined, newsOff: readonly string[] | undefined,
  newsOn: readonly string[] | undefined): TruckingOn {
  const off = new Set(newsOff ?? []);
  const switchedOn = new Set(newsOn ?? []);
  const on = (sources ?? []).filter((source) => source.kind === "news" && TRUCKING_NEWS.includes(source.id)
    && !off.has(source.id) && (source.opt_in !== true || switchedOn.has(source.id)));
  return {
    stories: on.filter((source) => !DIESEL_IDS.includes(source.id)).map((source) => source.id),
    diesel: on.some((source) => DIESEL_IDS.includes(source.id)),
  };
}

/** The block is hidden whole while every US trucking source is off. */
export function blockWanted(on: TruckingOn): boolean {
  return on.stories.length > 0 || on.diesel;
}

/** "A", "A and B", "A, B and C". */
function listed(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** The note under the stories: where they come from, and where to choose. */
export function noteWords(storyIds: readonly string[]): string {
  const names = storyIds.map((id) => STORY_NAMES[id] ?? id);
  const choose = "Choose sources in Settings, News, US trucking.";
  return names.length ? `From ${listed(names)}. ${choose}` : choose;
}

/** The fold button: "Show (6)" while folded, "Hide" while open; just "Show" while nothing is known yet (`count`
 *  null: no answer held), so that it never says there are no stories when it cannot know. */
export function foldWords(count: number | null, open: boolean): string {
  if (open) return "Hide";
  return count === null ? "Show" : `Show (${count})`;
}

/** The line under the heading, outside the folded part, so that it is seen and announced whether the stories are
 *  folded or not, and with only the diesel price on: looking, not answering, or out of date. "" otherwise. */
export function statusWords(held: boolean, failed: boolean): string {
  if (!held) return failed ? FAILED_WORDS : LOADING_WORDS;
  return failed ? STALE_WORDS : "";
}

/** Under the rows: "Show all 14", or "Show fewer"; "" when all fit. */
export function moreWords(count: number, all: boolean): string {
  if (count <= ROWS_FIRST) return "";
  return all ? "Show fewer" : `Show all ${count}`;
}

export interface DieselWords {
  /** "US diesel $4.786 a gallon, 21 Dec", with " (no newer figure from EIA yet)" when old. */
  line: string;
  /** "down 0.229 on the week before", "up 0.050 ...", "no change ...", or "". */
  change: string;
  direction: "up" | "down" | "same" | "";
  /** The figure is later than EIA normally runs. */
  old: boolean;
  /** The words to hover: what it is, for which Monday, who publishes it, and what it is not. */
  tip: string;
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The diesel line. `today` as YYYY-MM-DD: the year is said only when it is not this year's. */
export function dieselWords(figure: Figure, today: string): DieselWords {
  const value = figure.value.toFixed(3);
  const old = figure.age === "old";
  const line = `US diesel $${value} a gallon, ${dayWords(figure.date, figure.date.slice(0, 4) !== today.slice(0, 4))}`
    + (old ? OLD_WORDS : "");
  let change = "", direction: DieselWords["direction"] = "";
  if (figure.change !== null) {
    const moved = Math.abs(figure.change).toFixed(3);
    if (Number(moved) === 0) [change, direction] = ["no change on the week before", "same"];
    else if (figure.change > 0) [change, direction] = [`up ${moved} on the week before`, "up"];
    else [change, direction] = [`down ${moved} on the week before`, "down"];
  }
  const weekday = WEEKDAYS[new Date(`${figure.date}T00:00:00Z`).getUTCDay()] ?? "";
  const tip = `Average pump price of No. 2 diesel across the US, all taxes included, for ${weekday} `
    + `${dateLong(figure.date)}. ${figure.credit ? `${figure.credit.replace(/\.$/, "")}. ` : ""}`
    + "EIA publishes it once a week. This is not the wholesale diesel price in the markets ribbon.";
  return { line, change, direction, old, tip };
}
