// Tests of What's new's plain rules. Run with "npm test".
// Every version, date and line here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { State } from "./protocol";
import {
  autoPlan, cleanNotes, dateWords, headWords, heardWords, leadWords, MOST_VERSIONS, nextSeen, seenNow, since, sinceAsked,
} from "./whatsnewlogic";
import type { NotesEntry, WhatsNewAnswer } from "./whatsnewlogic";

/** Made-up notes from 0.1.0 up to `newest` (0.1.x), newest first. */
function notes(newest: number): NotesEntry[] {
  return Array.from({ length: newest + 1 }, (_, i) => newest - i)
    .map((patch) => ({ version: `0.1.${patch}`, date: "2026-12-01", lines: [`Change ${patch}.`] }));
}

function answer(over: Partial<WhatsNewAnswer> = {}): WhatsNewAnswer {
  return { current: "0.1.5", since: "0.1.3", notes: notes(5), problem: null, ...over };
}

type AutoState = Pick<State, "settings" | "tour_auto" | "whats_new_auto">;
function state(over: Partial<AutoState> = {}, settings: Record<string, unknown> = {}): AutoState {
  return { whats_new_auto: true, tour_auto: false, settings: { tour_seen: true, ...settings } as State["settings"], ...over };
}

const versions = (entries: NotesEntry[]): string[] => entries.map((entry) => entry.version);

test("a date is said in words, without the PC's time zone", () => {
  assert.equal(dateWords("2026-12-09"), "9 Dec 2026");
  assert.equal(dateWords("2026-01-31"), "31 Jan 2026");
  assert.equal(dateWords("2026-13-01"), "");
  assert.equal(dateWords("9 Dec"), "");
  assert.equal(dateWords(20261209), "");
  assert.equal(headWords({ version: "0.3.24", date: "2026-12-10" }), "0.3.24 · 10 Dec 2026");
  assert.equal(headWords({ version: "0.3.24", date: "soon" }), "0.3.24");
});

test("the engine's notes are checked: bad entries are left out, the rest kept as plain lines", () => {
  const raw = {
    current: "0.1.5", since: "0.1.3", problem: null,
    notes: [
      { version: "0.1.4", date: "2026-12-01", lines: ["Older."] },
      { version: "0.1.5", date: "2026-12-02", lines: ["<b>Bold?</b>", " two\n lines ", 7, "a‮b"] },
      { version: "0.1.6", date: "2026-12-03", lines: ["Newer than this copy."] },
      { version: "0.1.4", date: "2026-12-01", lines: ["Twice."] },
      { version: "soon", date: "2026-12-01", lines: ["No version."] },
      { version: "0.1.2", date: "yesterday", lines: ["No date."] },
      { version: "0.1.1", date: "2026-12-01", lines: [] },
      { version: "0.1.0", date: "2026-12-01", lines: Array.from({ length: 9 }, (_, i) => `L${i}`) },
      "0.0.9",
    ],
  };
  const clean = cleanNotes(raw);
  assert.ok(clean);
  assert.deepEqual(versions(clean.notes), ["0.1.5", "0.1.4", "0.1.0"], "newest first, each once, none above this copy");
  assert.deepEqual(clean.notes[0]?.lines, ["<b>Bold?</b>", "two lines", "ab"], "text stays text, made plain");
  assert.equal(clean.notes[1]?.lines[0], "Older.", "the first of a version is kept");
  assert.equal(clean.notes[2]?.lines.length, 5, "at most 5 lines");
  assert.equal(clean.problem, null);
  assert.equal(cleanNotes({ ...raw, since: "<i>" })?.since, "0.1.5", "unreadable: as if this version was seen");
  assert.equal(cleanNotes({ ...raw, problem: "  The notes\ncould not be read. " })?.problem, "The notes could not be read.");
  assert.equal(cleanNotes({ ...raw, current: "v0.1.5" }), null);
  assert.equal(cleanNotes({ ...raw, notes: "all" }), null);
  assert.equal(cleanNotes(null), null);
});

test("the versions since the one seen are listed newest first, at most 8", () => {
  assert.deepEqual(versions(since(notes(5), "0.1.3", "0.1.5").entries), ["0.1.5", "0.1.4"]);
  assert.deepEqual(since(notes(5), "0.1.5", "0.1.5").entries, []);
  assert.deepEqual(since(notes(5), "0.1.9", "0.1.5").entries, [], "a newer version seen (gone back): nothing");
  const many = since(notes(20), "0.1.0", "0.1.20");
  assert.equal(many.entries.length, MOST_VERSIONS);
  assert.equal(many.entries[0]?.version, "0.1.20");
  assert.equal(many.more, 20 - MOST_VERSIONS);
  // Versions with no entry are simply not there.
  assert.deepEqual(versions(since(notes(5).filter((e) => e.version !== "0.1.4"), "0.1.2", "0.1.5").entries), ["0.1.5", "0.1.3"]);
});

test("the version seen is the saved one, else what the engine worked out, and is never lowered", () => {
  assert.equal(seenNow({ whats_new_seen: "0.1.1" }, { since: "0.1.3" }), "0.1.1");
  assert.equal(seenNow({}, { since: "0.1.3" }), "0.1.3");
  assert.equal(seenNow({ whats_new_seen: "x" }, { since: "0.1.3" }), "0.1.3");
  assert.equal(seenNow(undefined, { since: "0.1.3" }), "0.1.3");
  assert.equal(nextSeen("0.1.3", "0.1.5"), "0.1.5");
  assert.equal(nextSeen("0.1.9", "0.1.5"), "0.1.9");
  assert.equal(nextSeen("bad", "0.1.5"), "0.1.5");
});

test("it opens by itself once after an update, and only when the engine offers it", () => {
  const plan = autoPlan(state(), answer(), false);
  assert.deepEqual(versions(plan?.show ?? []), ["0.1.5", "0.1.4"]);
  assert.equal(plan?.save, "0.1.5");
  assert.equal(plan?.more, 0);
  assert.deepEqual(versions(autoPlan(state({}, { whats_new_seen: "0.1.2" }), answer(), false)?.show ?? []),
    ["0.1.5", "0.1.4", "0.1.3"], "the saved setting wins");
  assert.equal(autoPlan(state({}, { whats_new_seen: "0.1.5" }), answer(), false), null, "seen already");
  assert.equal(autoPlan(state({}, { whats_new_seen: "0.1.7" }), answer(), false), null, "gone back: nothing, nothing saved");
  assert.equal(autoPlan(state(), answer({ since: "0.1.5" }), false), null, "a first install: the tour opens instead");
  assert.equal(autoPlan(state({ whats_new_auto: false }), answer(), false), null, "a developer copy");
  assert.equal(autoPlan(state({ whats_new_auto: undefined }), answer(), false), null);
  assert.equal(autoPlan(undefined, answer(), false), null);
  assert.equal(autoPlan(state(), null, false), null, "notes not read");
  assert.equal(autoPlan(state(), answer({ problem: "The notes could not be read." }), false), null);
  // A version with no notes of its own is saved quietly.
  const quiet = autoPlan(state(), answer({ notes: notes(3) }), false);
  assert.deepEqual(quiet, { show: [], more: 0, save: "0.1.5" });
});

test("the first-open tour comes first: What's new waits for the next start", () => {
  assert.equal(autoPlan(state({ tour_auto: true }, { tour_seen: false }), answer(), false), null);
  assert.equal(autoPlan(state(), answer(), true), null, "the tour is open");
  assert.ok(autoPlan(state({ tour_auto: true }, { tour_seen: true }), answer(), false), "the tour was seen");
  assert.ok(autoPlan(state({ tour_auto: false }, { tour_seen: false }), answer(), false), "the tour does not open by itself");
});

test("asked from the top strip, it lists what came since the start's version, else this version alone", () => {
  assert.deepEqual(versions(sinceAsked(answer()).entries), ["0.1.5", "0.1.4"]);
  assert.deepEqual(versions(sinceAsked(answer({ since: "0.1.5" })).entries), ["0.1.5"]);
  assert.deepEqual(sinceAsked(answer({ since: "0.1.5", notes: notes(3) })).entries, []);
});

test("its words are short and plain", () => {
  assert.equal(leadWords("since", "0.3.24"), "Updated to 0.3.24. Here is what changed.");
  assert.equal(leadWords("all", "0.3.24"), "Changes in each version, newest first.");
  assert.equal(leadWords("coming", "0.3.24", "0.3.25"), "Version 0.3.25 brings:");
  assert.equal(heardWords("0.3.24"), "What's new in 0.3.24 is open. Escape closes it.");
});
