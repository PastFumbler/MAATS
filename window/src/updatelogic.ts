// The plain rules of "knowing about updates" and of the one-button update
// (docs/ARCHITECTURE.md, "Installing", "Knowing about updates", "The one-button
// update"): checking the engine's UPDATE, what the quiet line in the top strip
// shows, and every sentence of it and of Settings > About. Tested without a
// browser (updatelogic.test.ts).
//
// The page never talks to GitHub: the engine asks, downloads and checks, and
// the page only shows what the engine says. The only text of GitHub's shown in
// the window is the notes block of the offered release's body, which our own
// release workflow writes from engine/data/whats-new.json: plain text, at most
// 8 lines of 200 characters, never as HTML (`offerNotes`; the What's new panel,
// ui/whatsnew.ts). Without notes, "What's new" asks the engine to open the
// release's page.

import type { UpdateJob, UpdateState } from "./protocol";
import { windowsSize } from "./settingslogic";

/** The sentence beside the switch in Settings > About. */
export const CHECK_ABOUT_WORDS = "Once a day the app asks GitHub whether there is a newer version. "
  + "GitHub sees your internet address and the app's version, nothing else.";
/** About's line in a copy set up from the source. */
export const DEVELOPER_WORDS = "Developer copy, set up from the source: update it with git pull and a rebuild.";

const CHECKS: readonly UpdateState["check"][] = ["off", "never", "checking", "newest", "available", "none", "wait", "offline"];
const JOB_STATES: readonly UpdateJob["state"][] = ["running", "failed", "done"];
const STEPS: readonly UpdateJob["step"][] = ["Checking the disk", "Downloading", "Checking the download", "Unpacking", "Restarting"];
const WHYS = ["start", "busy", "closed", "refused"] as const;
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

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A sentence of the engine's: plain text, one line, at most 240 characters. */
function sentence(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, 240) : "";
}

/** Control and invisible characters (bidi marks, zero-width ones), private-use and lone surrogates. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}]/gu;

/**
 * Someone else's line as plain words: every kind of space as one space, control and invisible characters
 * dropped, trimmed, at most `most` characters (cut short with "…"). "" for anything but text.
 */
export function plainLine(value: unknown, most = 200): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/\s/gu, " ").replace(HIDDEN, "").replace(/ +/g, " ").trim();
  return text.length <= most ? text : `${text.slice(0, most - 1).trimEnd()}…`;
}

/** The most lines of an offered release's notes the window shows. */
export const OFFER_MOST_LINES = 8;

/** UPDATE's `latest.notes`, checked: at most 8 plain lines; null for none (or anything else). */
export function offerNotes(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const lines = raw.map((line) => plainLine(line)).filter((line) => line !== "").slice(0, OFFER_MOST_LINES);
  return lines.length > 0 ? lines : null;
}

function version(value: unknown): string | null {
  return versionParts(value) !== null ? (value as string) : null;
}

/** UPDATE's `job`, checked; null when it cannot be read. */
export function cleanUpdateJob(raw: unknown): UpdateJob | null {
  if (typeof raw !== "object" || raw === null) return null;
  const j = raw as Record<string, unknown>;
  const done = count(j.done);
  const total = count(j.total);
  if (version(j.version) === null || !JOB_STATES.includes(j.state as UpdateJob["state"])
    || !STEPS.includes(j.step as UpdateJob["step"]) || done === null || total === null) return null;
  return {
    version: j.version as string, state: j.state as UpdateJob["state"], step: j.step as UpdateJob["step"],
    done: Math.min(done, total || done), total, speed: count(j.speed), left_s: count(j.left_s), line: sentence(j.line),
  };
}

/** The engine's UPDATE, checked; null when it cannot be read. A folder name is plain text, at most 260 characters. */
export function cleanUpdate(raw: unknown): UpdateState | null {
  if (typeof raw !== "object" || raw === null) return null;
  const u = raw as Record<string, unknown>;
  if (versionParts(u.current) === null || typeof u.installed !== "boolean" || typeof u.on !== "boolean") return null;
  if (!CHECKS.includes(u.check as UpdateState["check"])) return null;
  let latest: UpdateState["latest"] = null;
  if (typeof u.latest === "object" && u.latest !== null) {
    const { version: offeredVersion, size, notes } = u.latest as Record<string, unknown>;
    if (versionParts(offeredVersion) !== null && typeof size === "number" && Number.isFinite(size) && size > 0) {
      latest = { version: offeredVersion as string, size, notes: offerNotes(notes) };
    }
  }
  const folder = typeof u.folder === "string" && u.folder.length > 0 && u.folder.length <= 260 ? u.folder : null;
  let notUpdated: UpdateState["not_updated"] = null;
  if (typeof u.not_updated === "object" && u.not_updated !== null) {
    const { version: failedVersion, why } = u.not_updated as Record<string, unknown>;
    if (versionParts(failedVersion) !== null && WHYS.includes(why as (typeof WHYS)[number])) {
      notUpdated = { version: failedVersion as string, why: why as (typeof WHYS)[number] };
    }
  }
  return {
    current: u.current as string,
    installed: u.installed,
    folder: u.installed ? folder : null,
    on: u.on,
    check: u.check as UpdateState["check"],
    checked_at: time(u.checked_at),
    next_at: time(u.next_at),
    latest,
    dismissed: version(u.dismissed),
    // Only an installed copy is ever offered the button (the engine says so too).
    can_update: u.can_update === true && u.installed === true && latest !== null,
    failed: version(u.failed),
    job: cleanUpdateJob(u.job),
    after_update: version(u.after_update),
    not_updated: notUpdated,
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

/** "about 20 s left" under a minute (to the nearest 5 s), else as the map downloads say it. */
export function leftWords(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  if (seconds < 60) return `about ${Math.max(5, Math.round(seconds / 5) * 5)} s left`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `about ${minutes} min left` : `about ${Math.round(minutes / 60)} h left`;
}

/** "6.10 MB of 15.4 MB" (the sizes in Windows' wording). */
export function sizeWords(job: Pick<UpdateJob, "done" | "total">): string {
  return `${windowsSize(job.done)} of ${windowsSize(job.total)}`;
}

/** What a running update says: "Downloading 0.2.1 · 6.10 MB of 15.4 MB · about 20 s left", "Restarting on 0.2.1…". */
export function jobWords(job: UpdateJob): string {
  switch (job.step) {
    case "Checking the disk":
      return `Getting ready to download ${job.version}`;
    case "Downloading": {
      const parts = [`Downloading ${job.version}`];
      if (job.total > 0) parts.push(sizeWords(job));
      if (job.left_s !== null) parts.push(leftWords(job.left_s));
      return parts.join(" · ");
    }
    case "Checking the download":
      return `Checking the download of ${job.version}`;
    case "Unpacking":
      return `Unpacking ${job.version}`;
    case "Restarting":
      // (The engine's own line when the app did not close by itself: "Close it to finish the update".)
      return job.line || `Restarting on ${job.version}…`;
  }
}

/** Whether the app was told to close for the update but is still open (the engine asks the user to close it). */
function waitsForClose(job: UpdateJob): boolean {
  return job.step === "Restarting" && job.line !== "" && job.line !== `Restarting on ${job.version}…`;
}

/** The short form of the same, where the line has little room: what is happening, and to which version. */
export function jobBrief(job: UpdateJob): string {
  switch (job.step) {
    case "Checking the disk":
      return `Getting ${job.version} ready`;
    case "Downloading":
      return `Downloading ${job.version}`;
    case "Checking the download":
      return `Checking ${job.version}`;
    case "Unpacking":
      return `Unpacking ${job.version}`;
    case "Restarting":
      return waitsForClose(job) ? "Close the app to finish" : `Restarting on ${job.version}…`;
  }
}

/** The short words of a note of an update that did not happen, with its reason. */
export function notUpdatedBrief(note: NonNullable<UpdateState["not_updated"]>): string {
  switch (note.why) {
    case "start":
      return `${note.version} did not start`;
    case "busy":
      return `${note.version}: program in use`;
    case "closed":
      return `${note.version}: app did not close`;
    case "refused":
      return `${note.version} not installed`;
  }
}

/** How far the download is, 0 to 1 (the steps after it count as done). */
export function jobShare(job: UpdateJob): number {
  if (job.step === "Checking the disk") return 0;
  if (job.step !== "Downloading") return 1;
  return job.total > 0 ? Math.min(1, job.done / job.total) : 0;
}

/** What the note of an update that did not happen says. */
export function notUpdatedWords(update: Pick<UpdateState, "current" | "not_updated">): string {
  const note = update.not_updated;
  if (!note) return "";
  const still = `you are still on ${update.current}`;
  switch (note.why) {
    case "start":
      return `The update to ${note.version} did not start; ${still}. Nothing of yours was changed.`;
    case "busy":
      return `The update to ${note.version} could not be put in place: something was still using the program (another `
        + "Planeteer - MAATS window, or a folder window open in it). Close it, then press Update again. "
        + `${still[0]!.toUpperCase()}${still.slice(1)}; nothing was changed.`;
    case "closed":
      return `The update to ${note.version} was not put in place: the app did not close in time. Nothing was changed. `
        + "You can try again.";
    case "refused":
      return `The update to ${note.version} was not put in place: the downloaded copy did not look right. `
        + "Nothing was changed.";
  }
}

/** What the quiet line in the top strip says and offers, or null when it is not shown. */
export interface UpdateLine {
  /**
   * "offer": a newer version; "ask": the question before stopping a map download; "job": the update
   * running; "stopped": it stopped (or the made-up one ended); "updated": this run is the new version;
   * "not-updated": the update did not happen.
   */
  kind: "offer" | "ask" | "job" | "stopped" | "updated" | "not-updated";
  /** The sentence ("Version 0.2.1 is available"). */
  words: string;
  /** What stands in the line's "short" form instead of the sentence ("" for none). */
  brief: string;
  /** The tooltip of the line's words. */
  tip: string;
  version: string;
  /** What's new's words (or "Download it by hand"), null when it is not offered; and in the short form. */
  whatsNew: string | null;
  whatsNewShort: string;
  /** The Update button's words, null when it is not offered. */
  install: string | null;
  /** Later's words ("Not now" for the question), null when it is not offered. */
  later: string | null;
  /** A note: closed with a cross, for this window's life. */
  close: boolean;
  /** Names the note, so that a closed one stays closed (and a new one shows). */
  key: string;
  /** The progress bar, 0 to 1, while the update runs; else null. */
  share: number | null;
}

const KEPT = "your maps, settings and keys stay";

/**
 * The top strip's line, first that applies: the question before stopping a map download (`asking`,
 * this window's own); the update running; the note of the last one that stopped or ended; the note
 * after an update (done, or not done); a newer version on offer, unless "Later" was said to it (or
 * to a newer one). `closed` holds the keys of the notes closed in this window.
 */
export function updateLine(update: UpdateState | null | undefined, closed: ReadonlySet<string> = new Set(),
  asking: string | null = null): UpdateLine | null {
  if (!update) return null;
  const none = { brief: "", whatsNew: null, whatsNewShort: "", install: null, later: null, close: false, share: null };
  const job = update.job;
  if (job && job.state === "running") {
    // (The tooltip has the whole sentence, sizes too, for the forms that show only the short words.)
    return { ...none, kind: "job", words: jobWords(job), brief: jobBrief(job), version: job.version, key: `job:${job.version}`,
      tip: waitsForClose(job) ? job.line
        : `${jobWords(job)}. The app closes and opens again on ${job.version}; your maps, settings and keys stay.`
          .replace("…. ", "… "),
      share: jobShare(job) };
  }
  const version = offered(update);
  if (asking !== null && version === asking && update.can_update) {
    return { ...none, kind: "ask", words: "A download is running. Updating now stops it; you can start it again afterwards.",
      brief: "Stop the download?", tip: "Updating closes the app, which stops a map or place-list download.",
      version, install: "Update now", later: "Not now", key: `ask:${version}` };
  }
  if (job && !closed.has(`stopped:${job.version}:${job.line}`)) {
    const stopped = job.state === "failed";
    const again = stopped && version === job.version && update.can_update;
    return { ...none, kind: "stopped", words: job.line, brief: stopped ? `Update to ${job.version} stopped` : "Nothing installed (test)",
      tip: job.line,
      version: job.version, whatsNew: stopped ? "What's new" : null, whatsNewShort: "What's new",
      install: again ? "Try again" : null, close: true, key: `stopped:${job.version}:${job.line}` };
  }
  if (update.not_updated && !closed.has(`not:${update.not_updated.version}:${update.not_updated.why}`)) {
    const note = update.not_updated;
    const byHand = note.why === "start" || note.why === "refused";
    const words = notUpdatedWords(update);
    return { ...none, kind: "not-updated", words, brief: notUpdatedBrief(note),
      tip: `${words} ${byHand ? "Its page on GitHub has the zip: download it and run Install." : ""}`.trim(),
      version: note.version, whatsNew: version !== null ? (byHand ? "Download it by hand" : "What's new") : null,
      whatsNewShort: byHand ? "Get the zip" : "What's new", close: true, key: `not:${note.version}:${note.why}` };
  }
  if (update.after_update && !closed.has(`updated:${update.after_update}`)) {
    return { ...none, kind: "updated", words: `Updated to ${update.after_update}`, brief: `Updated to ${update.after_update}`,
      tip: `This is ${update.after_update}. Your maps, settings and keys stayed.`, version: update.after_update,
      // (The engine keeps the page of the release it updated to: What's new opens it.)
      whatsNew: "What's new", whatsNewShort: "What's new", close: true, key: `updated:${update.after_update}` };
  }
  if (version === null) return null;
  if (update.dismissed !== null && !isNewer(version, update.dismissed)) return null;
  const short = `${version} is out`;
  if (!update.installed) {
    return { ...none, kind: "offer", words: `Version ${version} is on GitHub`, version, whatsNew: "What's new", whatsNewShort: short,
      later: "Later", key: `offer:${version}`,
      tip: `You have ${update.current}. This copy was set up from the source: update it with git pull and a rebuild.` };
  }
  const tip = update.can_update
    ? `You have ${update.current}. Update downloads ${version} and restarts the app on it: ${KEPT}.`
    : `You have ${update.current}. Its update did not start before: download the zip from its page and run Install; ${KEPT}.`;
  return { ...none, kind: "offer", words: `Version ${version} is available`, version, whatsNew: "What's new", whatsNewShort: short,
    install: update.can_update ? "Update" : null, later: "Later", key: `offer:${version}`, tip };
}

/**
 * The line's forms, widest first: "Version 0.2.1 is available · What's new · Update · Later"; then
 * "0.2.1 is out · Update · Later"; then only the arrow (What's new), Update and a cross (Later), the
 * words kept for screen readers and in the tooltips. A note or the update running keeps its short
 * words in that form too ("0.2.1 did not start ×", "Downloading 0.2.1" and its bar): a message is
 * shown as words. Only "bare" drops them (the arrow and the cross alone), when nothing else fits.
 */
export const LINE_FORMS = ["full", "short", "icon", "bare"] as const;
export type LineForm = (typeof LINE_FORMS)[number];

/**
 * The widest form that fits in the room the top strip has left. The line takes its room from
 * the line of news: never from the app's name, the counters, the weather or the clock (`fits`
 * measures that). Only when not even the arrow and the cross fit so, may the weather's words
 * ("Overcast", in its tooltip too) shorten for them (`wordsMayGo`), as they already do first in
 * a narrow window; a note's short words are worth that ("icon" before "bare"). Null when not
 * even that is enough: the line then waits for room, and Settings > About still says it.
 */
export function lineForm(fits: (form: LineForm, wordsMayGo: boolean) => boolean): LineForm | null {
  return (["full", "short", "icon"] as const).find((form) => fits(form, false))
    ?? (["icon", "bare"] as const).find((form) => fits(form, true))
    ?? null;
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
  if (!update.installed) return `Version ${version} is on GitHub.`;
  const size = windowsSize(update.latest.size);
  return update.can_update
    ? `Version ${version} is available (${size}). Update downloads it and restarts the app on it: ${KEPT}.`
    : `Version ${version} is available (${size}). Its update did not start before: download it by hand from its page `
      + `and run Install; ${KEPT}.`;
}

/** What the last check found, for each of its states. */
function checkWords(update: UpdateState, now: Date): string {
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

/**
 * Settings > About's result line: the update running (or how it stopped), else what the last check
 * found, after the note of the last update (done, or not done) when this run has one.
 */
export function aboutResult(update: UpdateState | null | undefined, now: Date): string {
  if (!update) return "";
  const job = update.job;
  if (job && job.state === "running") {
    const said = jobWords(job);
    return /[.…]$/.test(said) ? said : `${said}.`;
  }
  if (job) return job.line;
  const note = update.not_updated ? notUpdatedWords(update)
    : update.after_update ? `Updated to ${update.after_update}.` : "";
  const found = checkWords(update, now);
  return note ? `${note} ${found}` : found;
}

/** About's line under the version: where the program is, or that it was set up from the source. */
export function copyWords(update: UpdateState | null | undefined): string {
  if (!update) return "";
  if (!update.installed) return DEVELOPER_WORDS;
  return update.folder ? `Installed in ${update.folder}` : "Installed from the release zip.";
}

/** Whether About shows "What's new" (what the offered version brings, or its page on GitHub). */
export function showsWhatsNew(update: UpdateState | null | undefined): boolean {
  return offered(update) !== null;
}

/** Whether About shows Update (the version on offer, in an installed copy, no update running). */
export function showsInstall(update: UpdateState | null | undefined): boolean {
  return !!update && update.can_update && offered(update) !== null && update.job?.state !== "running";
}
