// The plain rules of "knowing about updates" (docs/ARCHITECTURE.md, "Installing",
// "Knowing about updates"): checking the engine's UPDATE, whether the quiet line
// in the top strip shows, and every sentence of it and of Settings > About.
// Tested without a browser (updatelogic.test.ts).
//
// The page never talks to GitHub: the engine asks, and the page only shows
// what the engine says. "What's new" asks the engine to open the release's
// page; no text from GitHub is ever shown in the window.

import type { UpdateState } from "./protocol";
import { windowsSize } from "./settingslogic";

/** The sentence beside the switch in Settings > About. */
export const CHECK_ABOUT_WORDS = "Once a day the app asks GitHub whether there is a newer version. "
  + "GitHub sees your internet address and the app's version, nothing else.";
/** About's line in a copy set up from the source. */
export const DEVELOPER_WORDS = "Developer copy, set up from the source: update it with git pull and a rebuild.";

const CHECKS: readonly UpdateState["check"][] = ["off", "never", "checking", "newest", "available", "none", "wait", "offline"];
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

/** [X, Y, Z] of a version "X.Y.Z", or null for anything else. */
export function versionParts(text: unknown): [number, number, number] | null {
  if (typeof text !== "string") return null;
  const found = VERSION.exec(text);
  return found ? [Number(found[1]), Number(found[2]), Number(found[3])] : null;
}

/** True when `version` is strictly newer than `than` (numbers, not text). Anything unreadable is not newer. */
export function isNewer(version: unknown, than: unknown): boolean {
  const mine = versionParts(than);
  const theirs = versionParts(version);
  if (!mine || !theirs) return false;
  for (let at = 0; at < 3; at++) {
    if (theirs[at]! !== mine[at]!) return theirs[at]! > mine[at]!;
  }
  return false;
}

function time(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/** The engine's UPDATE, checked; null when it cannot be read. A folder name is plain text, at most 260 characters. */
export function cleanUpdate(raw: unknown): UpdateState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const u = raw as Record<string, unknown>;
  if (versionParts(u.current) === null || typeof u.installed !== "boolean" || typeof u.on !== "boolean") return null;
  if (!CHECKS.includes(u.check as UpdateState["check"])) return null;
  let latest: UpdateState["latest"] = null;
  if (typeof u.latest === "object" && u.latest !== null) {
    const { version, size } = u.latest as Record<string, unknown>;
    if (versionParts(version) !== null && typeof size === "number" && Number.isFinite(size) && size > 0) {
      latest = { version: version as string, size };
    }
  }
  const folder = typeof u.folder === "string" && u.folder.length > 0 && u.folder.length <= 260 ? u.folder : null;
  return {
    current: u.current as string,
    installed: u.installed,
    folder: u.installed ? folder : null,
    on: u.on,
    check: u.check as UpdateState["check"],
    checked_at: time(u.checked_at),
    next_at: time(u.next_at),
    latest,
    dismissed: versionParts(u.dismissed) !== null ? (u.dismissed as string) : null,
  };
}

/** The states in which a version found before stays on offer (the engine sends `latest` only then). */
const OFFERING: readonly UpdateState["check"][] = ["available", "checking", "wait", "offline"];

/**
 * The version on offer: while the check says "available", and also while a new question is on
 * its way or the last one got no answer or a "wait" (the release found is still there); only
 * one newer than this copy.
 */
export function offered(update: UpdateState | null | undefined): string | null {
  if (!update || !OFFERING.includes(update.check) || !update.latest) return null;
  return isNewer(update.latest.version, update.current) ? update.latest.version : null;
}

/** What the quiet line in the top strip says, or null when it is not shown. */
export interface UpdateLine {
  /** "Version 0.2.1 is available" (an installed copy) or "Version 0.2.1 is on GitHub" (a developer copy). */
  words: string;
  /** The tooltip of the line's words. */
  tip: string;
  /** What's new's words in the line's "short" form, where the words above give way: "0.2.1 is out". */
  short: string;
  version: string;
}

/**
 * The top strip's line: shown while a newer version is on offer and "Later"
 * was not said to it (nor to a newer one). The one-button update is built
 * later: until then the line has no Update button, in either kind of copy.
 */
export function updateLine(update: UpdateState | null | undefined): UpdateLine | null {
  const version = offered(update);
  if (!update || version === null) return null;
  if (update.dismissed !== null && !isNewer(version, update.dismissed)) return null;
  const short = `${version} is out`;
  return update.installed
    ? { words: `Version ${version} is available`, version, short,
      tip: `You have ${update.current}. Download the new zip from the project's page and run Install: your maps, settings and keys stay.` }
    : { words: `Version ${version} is on GitHub`, version, short,
      tip: `You have ${update.current}. This copy was set up from the source: update it with git pull and a rebuild.` };
}

/**
 * The line's forms, widest first: "Version 0.2.1 is available · What's new · Later"; then
 * "0.2.1 is out · Later"; then only the arrow (What's new) and a cross (Later), their words
 * kept for screen readers and in the tooltips.
 */
export const LINE_FORMS = ["full", "short", "icon"] as const;
export type LineForm = (typeof LINE_FORMS)[number];

/**
 * The widest form that fits in the room the top strip has left. The line takes its room from
 * the line of news: never from the app's name, the counters, the weather or the clock (`fits`
 * measures that). Only when not even the arrow and the cross fit so, may the weather's words
 * ("Overcast", in its tooltip too) shorten for them (`wordsMayGo`), as they already do first in
 * a narrow window. Null when not even that is enough: the line then waits for room, and
 * Settings > About still says it.
 */
export function lineForm(fits: (form: LineForm, wordsMayGo: boolean) => boolean): LineForm | null {
  return LINE_FORMS.find((form) => fits(form, false)) ?? (fits("icon", true) ? "icon" : null);
}

const pad = (n: number): string => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "today at 16:40", "yesterday at 09:05", "tomorrow at 05:10" or "on 3 Dec at 16:40", on this PC's clock. */
export function whenWords(seconds: number, now: Date): string {
  const at = new Date(seconds * 1000);
  const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  const day = (date: Date): number => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86_400_000;
  const apart = day(at) - day(now);
  if (apart === 0) return `today at ${clock}`;
  if (apart === -1) return `yesterday at ${clock}`;
  if (apart === 1) return `tomorrow at ${clock}`;
  return `on ${at.getDate()} ${MONTHS[at.getMonth()]} at ${clock}`;
}

/** "next try today at 22:40", or "" when the engine's timer does not run (the setting is off). */
function nextTry(update: UpdateState, now: Date): string {
  return update.next_at !== null ? `; next try ${whenWords(update.next_at, now)}` : "";
}

/** About's sentence for a newer version on offer, or null. (A developer copy's way to update is in the line above it.) */
function availableWords(update: UpdateState): string | null {
  const version = offered(update);
  if (version === null || !update.latest) return null;
  return update.installed
    ? `Version ${version} is available (${windowsSize(update.latest.size)}). Download it from the project's page and run Install: your maps, settings and keys stay.`
    : `Version ${version} is on GitHub.`;
}

/** Settings > About's result line, for each state of the check. */
export function aboutResult(update: UpdateState | null | undefined, now: Date): string {
  if (!update) return "";
  const checked = update.checked_at !== null ? ` (checked ${whenWords(update.checked_at, now)})` : "";
  // A version found before, when the last question got no answer or a "wait": both are said.
  const known = availableWords(update);
  const also = (attempt: string): string => (known !== null ? `${known} ${attempt}` : attempt);
  switch (update.check) {
    case "off":
      return "Checking is off.";
    case "never":
      return update.next_at !== null ? `Not checked yet; the first check is ${whenWords(update.next_at, now)}.`
        : "Not checked yet.";
    case "checking":
      return "Asking GitHub…";
    case "newest":
      return `You have the newest version${checked}.`;
    case "available":
      return known ?? `You have the newest version${checked}.`;
    case "none":
      return `No version has been published yet${checked}.`;
    case "wait":
      return also(`GitHub asks us to wait${nextTry(update, now) || "; try again later"}.`);
    case "offline":
      return also(`Could not reach GitHub${nextTry(update, now) || "; try again later"}.`);
  }
}

/** About's line under the version: where the program is, or that it was set up from the source. */
export function copyWords(update: UpdateState | null | undefined): string {
  if (!update) return "";
  if (!update.installed) return DEVELOPER_WORDS;
  return update.folder ? `Installed in ${update.folder}` : "Installed from the release zip.";
}

/** Whether About shows "What's new" (the release's page on GitHub). */
export function showsWhatsNew(update: UpdateState | null | undefined): boolean {
  return offered(update) !== null;
}
