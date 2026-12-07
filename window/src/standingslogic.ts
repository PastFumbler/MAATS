// Live race standings (docs/ARCHITECTURE.md, "Live race standings"): what
// the window works out about the tables the engine sends, plain reckoning
// with no page, tested without a browser. The engine asks a timing or results
// source only where that source may be read; the window checks what it was
// sent and says, in plain words, what the race card shows: a live table, the
// final result, or that there is no live timing that may be shown here.
//
// Every word here came from a source by way of the engine and is shown with
// textContent only.

import { isHttps } from "./newslogic";
import type { Race, RaceStandings, StandingsRow } from "./protocol";

/** At most this many tables are taken from one message, and this many rows from one table. */
export const TABLES_AT_MOST = 200;
export const ROWS_AT_MOST = 60;

/** The line of a race whose series has no source that may be shown. */
export const NO_TIMING_WORDS = "No live timing that may be shown here.";

const RACE_ID = /^r:[a-z0-9-]{1,24}:[a-z0-9-]{1,48}$/;
const SOURCE_ID = /^[a-z0-9-]{1,24}$/;
const NUMBER = /^[0-9A-Za-z]{1,4}$/;
const KINDS: readonly RaceStandings["kind"][] = ["live", "ended", "final"];

/** One plain line: control characters out, white space folded, at most `atMost` characters. */
function line(value: unknown, atMost: number): string {
  if (typeof value !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/\s+/g, " ").trim().slice(0, atMost);
}
const lineOrNull = (value: unknown, atMost: number): string | null => line(value, atMost) || null;
const whole = (value: unknown, least: number, most: number): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= least && value <= most;

/** One row as the page uses it, or null for something that cannot be one (no position, no driver). */
export function cleanRow(raw: unknown): StandingsRow | null {
  if (typeof raw !== "object" || raw === null) return null;
  const row = raw as Record<string, unknown>;
  const driver = line(row.driver, 48);
  if (!whole(row.pos, 1, 99) || !driver) return null;
  return {
    pos: row.pos, number: typeof row.number === "string" && NUMBER.test(row.number) ? row.number : null,
    driver, team: lineOrNull(row.team, 48), gap: lineOrNull(row.gap, 20),
    laps: whole(row.laps, 0, 2000) ? row.laps : null, status: lineOrNull(row.status, 24),
  };
}

/** One table as the page uses it, or null: a row that cannot be read is left out, not the table. */
export function cleanTable(raw: unknown): RaceStandings | null {
  if (typeof raw !== "object" || raw === null) return null;
  const table = raw as Record<string, unknown>;
  if (typeof table.race !== "string" || !RACE_ID.test(table.race)) return null;
  if (!KINDS.includes(table.kind as RaceStandings["kind"])) return null;
  if (typeof table.updated !== "number" || !Number.isFinite(table.updated)) return null;
  const seen = new Set<number>();
  const rows: StandingsRow[] = [];
  for (const one of (Array.isArray(table.rows) ? table.rows : []).slice(0, ROWS_AT_MOST * 2)) {
    const row = cleanRow(one);
    if (!row || seen.has(row.pos)) continue;
    seen.add(row.pos);
    rows.push(row);
  }
  if (rows.length === 0) return null;
  rows.sort((a, b) => a.pos - b.pos);
  return {
    race: table.race, session: line(table.session, 40) || "Race", kind: table.kind as RaceStandings["kind"],
    laps: whole(table.laps, 0, 2000) ? table.laps : null, rows: rows.slice(0, ROWS_AT_MOST),
    updated: table.updated,
    source_id: typeof table.source_id === "string" && SOURCE_ID.test(table.source_id) ? table.source_id : "",
    credit: line(table.credit, 120), credit_link: isHttps(table.credit_link) ? table.credit_link : null,
    licence: line(table.licence, 40), licence_link: isHttps(table.licence_link) ? table.licence_link : null,
    changes: line(table.changes, 120),
  };
}

/** Every table of a message, checked once more: at most 200, each race once. */
export function cleanStandings(raw: unknown): RaceStandings[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tables: RaceStandings[] = [];
  for (const one of raw.slice(0, TABLES_AT_MOST * 2)) {
    const table = cleanTable(one);
    if (!table || seen.has(table.race)) continue;
    seen.add(table.race);
    tables.push(table);
    if (tables.length === TABLES_AT_MOST) break;
  }
  return tables;
}

/** The table's heading: "Live standings", "Final result", or the last live table of a session now over. */
export function headWords(table: Pick<RaceStandings, "kind">): string {
  if (table.kind === "final") return "Final result";
  if (table.kind === "ended") return "Last standings before the finish";
  return "Live standings";
}

/** "Race, lap 14" while live; "Race, 36 laps" for a result; the session's name alone without laps. */
export function sessionWords(table: Pick<RaceStandings, "kind" | "session" | "laps">): string {
  if (table.laps === null || table.laps === 0) return table.session;
  if (table.kind === "final") return `${table.session}, ${table.laps} ${table.laps === 1 ? "lap" : "laps"}`;
  return `${table.session}, lap ${table.laps}`;
}

/** "Updated 4 s ago", "Updated 3 min ago", "Updated 2 h ago": how old the table is. */
export function stampWords(updated: number, now: number): string {
  const seconds = Math.max(0, Math.floor(now - updated));
  if (seconds < 2) return "Updated just now";
  if (seconds < 120) return `Updated ${seconds} s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 120) return `Updated ${minutes} min ago`;
  return `Updated ${Math.floor(minutes / 60)} h ago`;
}

/** What the Gap column says: the gap as given, else why the car is out, else a dash. */
export function gapWords(row: Pick<StandingsRow, "gap" | "status">): string {
  return row.gap ?? row.status ?? "–";
}

/** A time, "+N Lap(s)", "Leader" or the dash: short enough for one line. */
const GAP_TIME = /^(\+?[0-9:.]+( Laps?)?|Leader|–)$/;

/** True when the Gap column holds a reason ("Suspension failure"), not a time: it may take two lines. */
export function gapIsReason(words: string): boolean {
  return !GAP_TIME.test(words);
}

/**
 * The line a race card shows when it has no table: why there is none, or when one comes. Null for a
 * cancelled race (it has nothing to time).
 */
export function waitWords(race: Pick<Race, "timing" | "state" | "status">): string | null {
  if (race.status === "cancelled") return null;
  if (race.timing === "none") return NO_TIMING_WORDS;
  if (race.timing === "result") {
    if (race.state === "done") return `${NO_TIMING_WORDS} The result shows here once it is published.`;
    return `${NO_TIMING_WORDS} The result shows here after the race.`;
  }
  if (race.state === "now") return "Waiting for the live timing.";
  if (race.state === "done") return "The result shows here once it is published.";
  return "Live standings show here while a session is on.";
}
