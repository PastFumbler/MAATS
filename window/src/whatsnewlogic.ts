// The plain rules of What's new (docs/ARCHITECTURE.md, "What's new"): checking
// the engine's answer of GET /api/whats-new, which versions the panel lists,
// whether it opens by itself and what it then saves, and its words. Tested
// without a browser (whatsnewlogic.test.ts).
//
// The notes are the app's own (engine/data/whats-new.json, shipped with it);
// the only notes from GitHub are those of an offered version, checked by
// updatelogic.ts (offerNotes). Every line is shown as plain text.

import type { Settings, State } from "./protocol";
import { opensByItself as tourOpensByItself } from "./tourlogic";
import { isNewer, plainLine, versionParts } from "./updatelogic";

/** One version's notes. */
export interface NotesEntry { version: string; date: string; lines: string[] }

/** GET /api/whats-new, checked. */
export interface WhatsNewAnswer {
  /** This version. */
  current: string;
  /** The version whose notes had been seen when this run started. */
  since: string;
  /** Every version up to this one, newest first. */
  notes: NotesEntry[];
  /** Why there are none: the engine's sentence; else null. */
  problem: string | null;
}

/**
 * "since": what changed since the version last run (by itself, or from the top strip's "Updated to");
 * "all": every version (Settings, About); "coming": what an offered version brings (the update offer).
 */
export type WhatsNewMode = "since" | "all" | "coming";

/** The most versions the panel lists after an update; the older ones are in Settings, About. */
export const MOST_VERSIONS = 8;
export const MOST_LINES = 5;
export const OLDER_WORDS = "Older changes are in Settings, About, What's new.";
export const UNREAD_WORDS = "The notes could not be read.";
export const FROM_GITHUB_WORDS = "These notes come from the release on GitHub.";

const DATE = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Compares two versions as numbers, newest first. */
function newestFirst(one: NotesEntry, other: NotesEntry): number {
  if (isNewer(one.version, other.version)) return -1;
  return isNewer(other.version, one.version) ? 1 : 0;
}

/** "2026-12-09" as "9 Dec 2026" (fixed English month names; no Date, so no time zone); "" for anything else. */
export function dateWords(date: unknown): string {
  const found = typeof date === "string" ? DATE.exec(date) : null;
  if (!found) return "";
  const month = Number(found[2]);
  const day = Number(found[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  return `${day} ${MONTHS[month - 1]} ${found[1]}`;
}

/** One entry, checked: a version, a real date, 1 to 5 plain lines; else null. */
function cleanEntry(raw: unknown): NotesEntry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { version, date, lines } = raw as Record<string, unknown>;
  if (versionParts(version) === null || dateWords(date) === "" || !Array.isArray(lines)) return null;
  const kept = lines.map((line) => plainLine(line)).filter((line) => line !== "").slice(0, MOST_LINES);
  return kept.length > 0 ? { version: version as string, date: date as string, lines: kept } : null;
}

/** The engine's GET /api/whats-new, checked (untrusted, as every answer); null when it cannot be read. */
export function cleanNotes(raw: unknown): WhatsNewAnswer | null {
  if (typeof raw !== "object" || raw === null) return null;
  const a = raw as Record<string, unknown>;
  if (versionParts(a.current) === null || !Array.isArray(a.notes)) return null;
  const current = a.current as string;
  const seen = new Set<string>();
  const notes: NotesEntry[] = [];
  for (const one of a.notes) {
    const entry = cleanEntry(one);
    if (!entry || seen.has(entry.version) || isNewer(entry.version, current)) continue;
    seen.add(entry.version);
    notes.push(entry);
  }
  notes.sort(newestFirst);
  const problem = plainLine(a.problem, 240);
  return {
    current,
    // Unreadable: as if this version had been seen (nothing shows by itself).
    since: versionParts(a.since) !== null ? (a.since as string) : current,
    notes,
    problem: problem === "" ? null : problem,
  };
}

/** The versions newer than `seen`, up to `current`, newest first: at most 8, and how many more there are. */
export function since(notes: readonly NotesEntry[], seen: string, current: string): { entries: NotesEntry[]; more: number } {
  const newer = notes.filter((entry) => isNewer(entry.version, seen) && !isNewer(entry.version, current));
  return { entries: newer.slice(0, MOST_VERSIONS), more: Math.max(0, newer.length - MOST_VERSIONS) };
}

/** The version whose notes this user has seen: the setting once saved, else what the engine worked out. */
export function seenNow(settings: Pick<Settings, "whats_new_seen"> | undefined, answer: Pick<WhatsNewAnswer, "since">): string {
  const saved = settings?.whats_new_seen;
  return versionParts(saved) !== null ? (saved as string) : answer.since;
}

/** What is saved as seen: the newer of the two. Never lowered (a version gone back to shows nothing). */
export function nextSeen(seen: string, current: string): string {
  return isNewer(current, seen) || versionParts(seen) === null ? current : seen;
}

/** What What's new does by itself once the page has the state and the engine's notes. */
export interface AutoPlan {
  /** The versions to show, newest first ([]: nothing to show, only `save`). */
  show: NotesEntry[];
  more: number;
  /** The version to save as seen. */
  save: string;
}

/**
 * Whether What's new opens by itself on this start, and what it then saves (null: nothing at all). Only when the
 * engine offers it (`whats_new_auto`), the first-open tour does not open (it comes first: What's new waits for
 * the next start), the notes could be read, and this version is newer than the one whose notes were seen. It is
 * saved as seen as it opens ("once" means once shown); with no notes to show, it is saved quietly.
 */
export function autoPlan(state: Pick<State, "settings" | "tour_auto" | "whats_new_auto"> | undefined,
  answer: WhatsNewAnswer | null, tourOpen: boolean): AutoPlan | null {
  if (state?.whats_new_auto !== true || tourOpen || tourOpensByItself(state, false)) return null;
  if (!answer || answer.problem !== null) return null;
  const seen = seenNow(state.settings, answer);
  if (!isNewer(answer.current, seen)) return null;
  const { entries, more } = since(answer.notes, seen, answer.current);
  return { show: entries, more, save: nextSeen(seen, answer.current) };
}

/**
 * The versions "since" lists when asked from the top strip's "Updated to": those since the version seen when this
 * run started (as the panel that opened by itself); this version's alone when that list is empty.
 */
export function sinceAsked(answer: WhatsNewAnswer): { entries: NotesEntry[]; more: number } {
  const listed = since(answer.notes, answer.since, answer.current);
  if (listed.entries.length > 0) return listed;
  return { entries: answer.notes.filter((entry) => entry.version === answer.current), more: 0 };
}

/** The sentence under the title. */
export function leadWords(mode: WhatsNewMode, current: string, offered: string | null = null): string {
  switch (mode) {
    case "since":
      return `Updated to ${current}. Here is what changed.`;
    case "all":
      return "Changes in each version, newest first.";
    case "coming":
      return `Version ${offered ?? ""} brings:`;
  }
}

/** A version's heading: "0.3.24 · 10 Dec 2026". */
export function headWords(entry: Pick<NotesEntry, "version" | "date">): string {
  const day = dateWords(entry.date);
  return day ? `${entry.version} · ${day}` : entry.version;
}

/** Said to screen readers when it opened by itself (the keyboard stays where it was). */
export function heardWords(version: string): string {
  return `What's new in ${version} is open. Escape closes it.`;
}
