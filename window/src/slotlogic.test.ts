// Tests of the slots over the map (DESIGN.md, section 5; stage R1): where the Alert slot goes, who shows in
// it, where "Look for news in this area" stands, and how the notes pass. Run with "npm test".
//
// The map's widths here are the real ones: 1210 (a 1366 window, nothing open), 911 (the side panel open),
// 545 (a 1000 window with the side panel open) and 400; 844 is a 1000 window with the side panel closed, where
// the News handle takes about 110 px at the map's top right.

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  alertPlace, alertShows, areaNewsTop, foldedWords, NO_NOTES, noteStep, notesLeft, notesRight, SLOT,
} from "./slotlogic";
import type { Notes, Waiting } from "./slotlogic";

const place = (mapWidth: number, notesWidth = 0, rightReserve = 0, strip = false, scale = 1) =>
  alertPlace({ mapWidth, notesWidth, strip, rightReserve, scale });

test("the design's sizes", () => {
  assert.deepEqual(SLOT, {
    gap: 8, notesMost: 488, chipMost: 240, foldedMost: 112, alertMost: 468, alertLeast: 320,
    strip: { width: 299, height: 64 }, secondLine: 36, twoLineUnder: 400, noteMs: 8000, queueMost: 3,
  });
});

test("with room, the Alert slot stands on the top line, centred in the span the notes leave", () => {
  // No notes: centred in the map.
  assert.deepEqual(place(1210), { line: "top", left: 371, top: 8, width: 468, twoLine: false });
  assert.equal(place(1210).left + 468 / 2, 1210 / 2);
  // One chip, two chips: it moves right, and stays on the top line.
  assert.deepEqual(place(1210, 240), { line: "top", left: 495, top: 8, width: 468, twoLine: false });
  assert.deepEqual(place(1210, 488), { line: "top", left: 619, top: 8, width: 468, twoLine: false });
  // The side panel open at 1366: still the top line with nothing or one chip.
  assert.deepEqual(place(911), { line: "top", left: 222, top: 8, width: 468, twoLine: false });
  assert.deepEqual(place(911, 240), { line: "top", left: 346, top: 8, width: 468, twoLine: false });
  // It never starts closer than 8 px to the notes, nor ends closer than 8 px to the map's right edge.
  for (const [width, notes] of [[1210, 240], [1210, 488], [911, 240], [545, 0]] as const) {
    const at = place(width, notes);
    assert.equal(at.line, "top");
    assert.ok(at.left >= (notes ? 8 + notes + 8 : 8), `${width}, ${notes}: ${at.left}`);
    assert.ok(at.left + at.width <= width - 8, `${width}, ${notes}: ${at.left + at.width}`);
  }
});

test("where the span beside the notes is too short, it takes the second line, 36 px lower", () => {
  // Two chips beside the open side panel: the span is 399, under 468.
  assert.deepEqual(place(911, 488), { line: "second", left: 222, top: 44, width: 468, twoLine: false });
  // A 1000 window with the side panel open: one chip is enough.
  assert.deepEqual(place(545), { line: "top", left: 39, top: 8, width: 468, twoLine: false });
  assert.deepEqual(place(545, 240), { line: "second", left: 39, top: 44, width: 468, twoLine: false });
  assert.deepEqual(place(545, 488), { line: "second", left: 39, top: 44, width: 468, twoLine: false });
});

test("under 400 px wide the banner's words take two lines", () => {
  assert.deepEqual(place(400), { line: "top", left: 12, top: 8, width: 376, twoLine: true });
  assert.deepEqual(place(400, 240), { line: "second", left: 8, top: 44, width: 384, twoLine: true });
  assert.deepEqual(place(400, 488), { line: "second", left: 8, top: 44, width: 384, twoLine: true });
  assert.equal(place(424).twoLine, false, "400 px wide is one line");
  assert.equal(place(423).twoLine, true);
});

test("until R3a: the top line keeps clear of the News handle at the map's top right; the second line does not", () => {
  // A 1000 window, the side panel closed (the map 844 px), one chip (240 px), the handle 110 px with its gap.
  const handle = place(844, 240, 110);
  assert.deepEqual(handle, { line: "top", left: 257, top: 8, width: 468, twoLine: false });
  assert.ok(handle.left + handle.width <= 844 - 110 - 8, `its right edge ${handle.left + handle.width} runs onto the handle`);
  // No notes: centred in the span left of the handle.
  assert.deepEqual(place(844, 0, 110), { line: "top", left: 133, top: 8, width: 468, twoLine: false });
  // Where the handle leaves too short a span it takes the second line, under the handle, centred in the map.
  assert.equal(place(844, 330, 0).line, "top", "without the handle a 330 px note leaves room on the top line");
  assert.deepEqual(place(844, 330, 110), { line: "second", left: 188, top: 44, width: 468, twoLine: false });
  assert.deepEqual(place(844, 488, 110), { line: "second", left: 188, top: 44, width: 468, twoLine: false });
  // Every answer ends left of the handle or is on the second line.
  for (const notes of [0, 100, 240, 300, 330, 488]) {
    const at = place(844, notes, 110);
    assert.ok(at.line === "second" || at.left + at.width <= 844 - 110 - 8, `${notes}: ${JSON.stringify(at)}`);
  }
  // Reserve 0 (the handle hidden): the answer without it.
  assert.deepEqual(place(844, 240, 0), { line: "top", left: 312, top: 8, width: 468, twoLine: false });
  assert.deepEqual(place(844, 0, 0), { line: "top", left: 188, top: 8, width: 468, twoLine: false });
  assert.deepEqual(place(1210, 240, 0), place(1210, 240));
  assert.deepEqual(place(844, 240, -5), place(844, 240, 0), "a reserve under 0 counts as none");
  // With the strip over the corner (R3b) the wider of the two is kept clear.
  assert.deepEqual(place(1210, 240, 110, true), place(1210, 240, 0, true));
  assert.deepEqual(place(1210, 0, 400, true), { line: "top", left: 171, top: 8, width: 468, twoLine: false });
});

test("everything grows with the window's lettering", () => {
  const big = place(1600, 0, 0, false, 17 / 13);
  assert.equal(big.width, Math.round(468 * 17 / 13));
  assert.equal(big.top, Math.round(8 * 17 / 13));
  assert.equal(place(1000, 600, 0, false, 17 / 13).top, Math.round((8 + 36) * 17 / 13));
  assert.equal(place(500, 0, 0, false, 17 / 13).twoLine, true, "469 px wide, under 400 x 17/13");
});

test("for R3b: with the tracking strip over the map's corner the free span ends 8 px left of the strip", () => {
  // DESIGN.md 5.2's table. Nothing open, tracking, one chip: the span is 647.
  assert.deepEqual(place(1210, 240, 0, true), { line: "top", left: 346, top: 8, width: 468, twoLine: false });
  assert.ok(place(1210, 240, 0, true).left + 468 <= 1210 - 299 - 8);
});

test("for R3b: beside the strip the second line is centred in the width left of it", () => {
  // Two chips: the span is 399; the width left of the strip is 895.
  assert.deepEqual(place(1210, 488, 0, true), { line: "second", left: 222, top: 44, width: 468, twoLine: false });
  // A wide drawer, the dock folded (W = 689): 374 px left of the strip, so two lines of words.
  assert.deepEqual(place(689, 240, 0, true), { line: "second", left: 8, top: 44, width: 374, twoLine: true });
  assert.ok(place(689, 240, 0, true).left + 374 <= 689 - 299 - 8);
});

test("for R3b: with under 320 px left of the strip it goes under the strip, centred in the map", () => {
  // 1000 x 600, a drawer open, the dock folded (W = 597): 282 px left of the strip.
  assert.deepEqual(place(597, 240, 0, true), { line: "under", left: 65, top: 72, width: 468, twoLine: false });
  assert.deepEqual(place(597, 0, 0, true), { line: "under", left: 65, top: 72, width: 468, twoLine: false });
  // Exactly 320 left of the strip is still the second line.
  assert.equal(place(635, 240, 0, true).line, "second");
  assert.equal(place(634, 240, 0, true).line, "under");
  // A very narrow map: as wide as the map less 24.
  assert.deepEqual(place(324, 0, 0, true), { line: "under", left: 12, top: 72, width: 300, twoLine: true });
});

test("\"Look for news in this area\" stands under the Alert slot, else on the first line the notes leave free", () => {
  const own = 220;
  // Nothing in the slot, no notes: the top line.
  assert.equal(areaNewsTop({ mapWidth: 1210, notesWidth: 0, ownWidth: own, alert: null, scale: 1 }), 8);
  // A chip that ends left of the centred button: still the top line.
  assert.equal(areaNewsTop({ mapWidth: 1210, notesWidth: 240, ownWidth: own, alert: null, scale: 1 }), 8);
  assert.equal(areaNewsTop({ mapWidth: 1210, notesWidth: 479, ownWidth: own, alert: null, scale: 1 }), 8, "16 + 479 = 495 = (1210 - 220) / 2");
  assert.equal(areaNewsTop({ mapWidth: 1210, notesWidth: 480, ownWidth: own, alert: null, scale: 1 }), 44);
  // A 1000 window with the side panel open and a long note: the second line.
  assert.equal(areaNewsTop({ mapWidth: 545, notesWidth: 488, ownWidth: own, alert: null, scale: 1 }), 44);
  assert.equal(areaNewsTop({ mapWidth: 545, notesWidth: 240, ownWidth: own, alert: null, scale: 1 }), 44);
  assert.equal(areaNewsTop({ mapWidth: 545, notesWidth: 0, ownWidth: own, alert: null, scale: 1 }), 8);
  // Under a banner on the top line (8 + 44 high), and on the second line (44 + 44).
  assert.equal(areaNewsTop({ mapWidth: 1210, notesWidth: 240, ownWidth: own, alert: { bottom: 52 }, scale: 1 }), 60);
  assert.equal(areaNewsTop({ mapWidth: 545, notesWidth: 488, ownWidth: own, alert: { bottom: 88 }, scale: 1 }), 96);
  // The banner's list open: under all of it.
  assert.equal(areaNewsTop({ mapWidth: 1210, notesWidth: 0, ownWidth: own, alert: { bottom: 272 }, scale: 1 }), 280);
  // A larger lettering: the gaps grow with it.
  assert.equal(areaNewsTop({ mapWidth: 1600, notesWidth: 0, ownWidth: own, alert: null, scale: 1.25 }), 10);
  assert.equal(areaNewsTop({ mapWidth: 700, notesWidth: 600, ownWidth: own, alert: null, scale: 1.25 }), 55);
});

test("one thing at a time in the Alert slot, by rank: the Moon bar, the banner, the update line, the start card", () => {
  const none = { moon: false, banner: false, quiet: false, start: false };
  assert.equal(alertShows(none), null);
  assert.equal(alertShows({ ...none, start: true }), "start-hint");
  assert.equal(alertShows({ ...none, start: true, quiet: true }), "update-line");
  assert.equal(alertShows({ ...none, start: true, quiet: true, banner: true }), "alerts");
  assert.equal(alertShows({ moon: true, banner: true, quiet: true, start: true }), "moon-note");
  assert.equal(alertShows({ ...none, moon: true }), "moon-note");
  assert.equal(alertShows({ ...none, banner: true }), "alerts");
  assert.equal(alertShows({ ...none, quiet: true }), "update-line");
});

const feed = (id: string): Waiting => ({ id, kind: "feed", button: false });
const own = (id: string, button = false): Waiting => ({ id, kind: "own", button });
const add = (notes: Notes, entry: Waiting, at: number): Notes => noteStep(notes, { type: "add", entry, at });
const tick = (notes: Notes, at: number, held = false): Notes => noteStep(notes, { type: "tick", at, held });

test("a note shows at once, for 8 seconds, and the next one after it, in the order they came", () => {
  let notes = add(NO_NOTES, feed("cameras"), 1000);
  assert.deepEqual(notes, { now: feed("cameras"), since: 1000, waiting: [] });
  notes = add(notes, feed("races"), 2000);
  notes = add(notes, feed("news"), 3000);
  assert.deepEqual(notes.waiting, [feed("races"), feed("news")]);
  assert.equal(tick(notes, 8999), notes, "not yet 8 seconds");
  notes = tick(notes, 9000);
  assert.deepEqual(notes, { now: feed("races"), since: 9000, waiting: [feed("news")] });
  assert.equal(tick(notes, 16999), notes);
  notes = tick(notes, 17000);
  assert.deepEqual(notes, { now: feed("news"), since: 17000, waiting: [] });
  notes = tick(notes, 25000);
  assert.deepEqual(notes, { now: null, since: 25000, waiting: [] });
  assert.equal(tick(notes, 99000), notes, "nothing shows: a tick changes nothing");
});

test("a note stays while it is under the pointer or holds the keyboard", () => {
  let notes = add(NO_NOTES, own("stopped"), 0);
  notes = add(notes, feed("cameras"), 10);
  assert.equal(tick(notes, 8000, true), notes);
  assert.equal(tick(notes, 60000, true), notes);
  assert.deepEqual(tick(notes, 60250), { now: feed("cameras"), since: 60250, waiting: [] }, "let go: the next one");
});

test("at most three wait: a fourth feed note pushes the oldest waiting one out, never the one on show", () => {
  let notes = NO_NOTES;
  for (const [index, id] of ["a", "b", "c", "d"].entries()) notes = add(notes, feed(id), index);
  assert.deepEqual(notes, { now: feed("a"), since: 0, waiting: [feed("b"), feed("c"), feed("d")] });
  notes = add(notes, feed("e"), 5);
  assert.deepEqual(notes, { now: feed("a"), since: 0, waiting: [feed("c"), feed("d"), feed("e")] });
});

test("an own note added while a feed's note shows takes its place at once; the feed's note shows next", () => {
  let notes = add(NO_NOTES, feed("cameras"), 1000);
  notes = add(notes, feed("news"), 1500);
  notes = add(notes, own("stopped", true), 2000);
  assert.deepEqual(notes, { now: own("stopped", true), since: 2000, waiting: [feed("cameras"), feed("news")] });
  assert.equal(tick(notes, 9999), notes, "the own note has its full 8 seconds");
  notes = tick(notes, 10000);
  assert.deepEqual(notes, { now: feed("cameras"), since: 10000, waiting: [feed("news")] }, "the feed's note again, with 8 seconds anew");
  assert.equal(tick(notes, 17999), notes);
});

test("an own note goes ahead of every waiting feed note, behind the own notes already waiting", () => {
  // An own note shows; three feed notes wait.
  let notes = add(NO_NOTES, own("stopped", true), 0);
  for (const [index, id] of ["a", "b", "c"].entries()) notes = add(notes, feed(id), index + 1);
  assert.deepEqual(notes.waiting, [feed("a"), feed("b"), feed("c")]);
  // A second own note: ahead of the three; the oldest feed note makes room.
  notes = add(notes, own("weather-on", true), 10);
  assert.deepEqual(notes, { now: own("stopped", true), since: 0, waiting: [own("weather-on", true), feed("b"), feed("c")] });
  // A third: behind the second, still ahead of the feeds.
  notes = add(notes, own("copied"), 11);
  assert.deepEqual(notes.waiting, [own("weather-on", true), own("copied"), feed("c")]);
  // They show in that order.
  notes = tick(notes, 8000);
  assert.deepEqual(notes.now, own("weather-on", true));
  notes = tick(notes, 16000);
  assert.deepEqual(notes.now, own("copied"));
  notes = tick(notes, 24000);
  assert.deepEqual(notes, { now: feed("c"), since: 24000, waiting: [] });
});

test("two own notes keep their order", () => {
  let notes = add(NO_NOTES, own("x", true), 0);
  notes = add(notes, own("y", true), 1);
  notes = add(notes, own("z"), 2);
  assert.deepEqual(notes.waiting, [own("y", true), own("z")]);
  notes = tick(notes, 8000);
  assert.deepEqual(notes, { now: own("y", true), since: 8000, waiting: [own("z")] });
});

test("the limit drops feed notes first, and never an own note with a button", () => {
  let notes = add(NO_NOTES, own("x", true), 0);
  notes = add(notes, own("y", true), 1);
  notes = add(notes, own("z", true), 2);
  notes = add(notes, feed("a"), 3);
  assert.deepEqual(notes.waiting, [own("y", true), own("z", true), feed("a")]);
  // A fourth: the feed note goes, not an own note with a button.
  notes = add(notes, feed("b"), 4);
  assert.deepEqual(notes.waiting, [own("y", true), own("z", true), feed("b")]);
  notes = add(notes, own("w", true), 5);
  assert.deepEqual(notes.waiting, [own("y", true), own("z", true), own("w", true)]);
  // Three own notes with a button wait: a feed note finds no room, and nothing changes.
  assert.equal(add(notes, feed("c"), 6), notes);
  // A fourth own note with a button: none is dropped, the list holds four.
  notes = add(notes, own("v", true), 7);
  assert.deepEqual(notes.waiting, [own("y", true), own("z", true), own("w", true), own("v", true)]);
});

test("an own note without a button (\"Copied.\") is dropped by the limit only after every feed note", () => {
  let notes = add(NO_NOTES, own("x", true), 0);
  notes = add(notes, own("copied"), 1);
  notes = add(notes, feed("a"), 2);
  notes = add(notes, feed("b"), 3);
  assert.deepEqual(notes.waiting, [own("copied"), feed("a"), feed("b")]);
  notes = add(notes, feed("c"), 4);
  assert.deepEqual(notes.waiting, [own("copied"), feed("b"), feed("c")], "a feed note went, not \"Copied.\"");
  notes = add(notes, own("u", true), 5);
  assert.deepEqual(notes.waiting, [own("copied"), own("u", true), feed("c")]);
  notes = add(notes, own("v", true), 6);
  assert.deepEqual(notes.waiting, [own("copied"), own("u", true), own("v", true)]);
  // No feed note is left to drop: now "Copied." goes.
  notes = add(notes, own("w", true), 7);
  assert.deepEqual(notes.waiting, [own("u", true), own("v", true), own("w", true)]);
  // With only own notes waiting, a fourth own note without a button is the one that finds no room.
  assert.equal(add(notes, own("copied-again"), 8), notes);
});

test("a note already showing or waiting is not added twice", () => {
  let notes = add(NO_NOTES, feed("a"), 0);
  notes = add(notes, feed("b"), 1);
  assert.equal(add(notes, feed("a"), 2), notes);
  assert.equal(add(notes, feed("b"), 2), notes);
  assert.equal(add(notes, own("b"), 2), notes, "by its id, whatever its kind");
});

test("a note whose cause ended is dropped wherever it is", () => {
  let notes = NO_NOTES;
  for (const [index, id] of ["a", "b", "c"].entries()) notes = add(notes, feed(id), index);
  assert.deepEqual(noteStep(notes, { type: "drop", id: "b", at: 50 }), { now: feed("a"), since: 0, waiting: [feed("c")] });
  // The one on show: the next one takes its place, with its own 8 seconds.
  const after = noteStep(notes, { type: "drop", id: "a", at: 50 });
  assert.deepEqual(after, { now: feed("b"), since: 50, waiting: [feed("c")] });
  assert.equal(tick(after, 8049), after);
  assert.equal(noteStep(notes, { type: "drop", id: "nobody", at: 50 }), notes);
  assert.deepEqual(noteStep(add(NO_NOTES, feed("a"), 0), { type: "drop", id: "a", at: 9 }), { now: null, since: 9, waiting: [] });
});

test("the note on show can be ended early", () => {
  let notes = add(NO_NOTES, feed("a"), 0);
  notes = add(notes, feed("b"), 1);
  notes = noteStep(notes, { type: "skip", at: 500 });
  assert.deepEqual(notes, { now: feed("b"), since: 500, waiting: [] });
  notes = noteStep(notes, { type: "skip", at: 600 });
  assert.deepEqual(notes, { now: null, since: 600, waiting: [] });
  assert.equal(noteStep(notes, { type: "skip", at: 700 }), notes);
});

test("the words of the folded chips, and where the Notes slot starts beside an open panel", () => {
  assert.equal(foldedWords(1), "Filters on (1)");
  assert.equal(foldedWords(2), "Filters on (2)");
  assert.equal(notesLeft(null, 78), 0);
  assert.equal(notesLeft(377, 78), 299);
  assert.equal(notesLeft(376.2, 78), 299, "a part of a pixel counts as one");
  assert.equal(notesLeft(60, 78), 0, "a panel left of the map takes nothing");
});

test("until R3a the Notes slot ends 8 px left of the Travel advice panel, when that stands beside its line", () => {
  // A 1000 window: the map from 78 to 922, the panel 25rem (325 px) wide, 1.2rem (15.6 px) in from the right.
  const panel = { left: 922 - 15.6 - 325, top: 50 };
  assert.equal(notesRight({ panel: null, mapRight: 922, notesBottom: 80, scale: 1 }), 0);
  assert.equal(notesRight({ panel, mapRight: 922, notesBottom: 80, scale: 1 }), Math.ceil(15.6 + 325 + 8));
  assert.equal(notesRight({ panel: { ...panel, top: 80 }, mapRight: 922, notesBottom: 80, scale: 1 }), 0,
    "a panel that starts under the notes' line (below the News handle) takes nothing");
  assert.equal(notesRight({ panel, mapRight: 922, notesBottom: 80, scale: 1.5 }), Math.ceil(15.6 + 325 + 12));
});
