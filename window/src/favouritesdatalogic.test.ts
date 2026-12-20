// Tests of the words of "Move your favourites" (Settings, Data): the engine's answers to Export and Import checked
// (untrusted: only whole counts are taken, nothing shown as it is), the counts in words, Cancel, and refusals.
// Run with "npm test".

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  answerWords, CANCELLED_WORDS, EXPORT_WORDS, exportedWords, IMPORT_WORDS, importChanged, importedWords,
  NO_ENGINE_WORDS, NOTHING_NEW_WORDS, OPEN_WAIT_WORDS, refusedWords, SAVE_WAIT_WORDS, waitingWords,
} from "./favouritesdatalogic";

test("the counts in words, as the engine says them", () => {
  assert.equal(exportedWords(3, 12400), "Exported 3 favourites and 12,400 positions.");
  assert.equal(exportedWords(1, 1), "Exported 1 favourite and 1 position.");
  assert.equal(exportedWords(2, 0), "Exported 2 favourites and 0 positions.");
  assert.equal(importedWords(3, 1, 12400), "Added 3 favourites, updated 1, 12,400 positions added.");
  assert.equal(importedWords(1, 0, 1), "Added 1 favourite, updated 0, 1 position added.");
  assert.equal(importedWords(0, 2, 0), "Added 0 favourites, updated 2, 0 positions added.");
  assert.equal(importedWords(0, 0, 0), NOTHING_NEW_WORDS);
});

test("the engine's answers are checked: whole counts only", () => {
  assert.equal(answerWords("export", { favourites: 2, points: 1500, said: "ignored" }),
    "Exported 2 favourites and 1,500 positions.");
  assert.equal(answerWords("import", { added: 1, updated: 0, points: 20 }),
    "Added 1 favourite, updated 0, 20 positions added.");
  for (const bad of [null, [], "Exported", { favourites: 2 }, { favourites: -1, points: 0 }, { favourites: 1.5, points: 0 },
    { favourites: "2", points: 0 }, { favourites: 2, points: Infinity }]) {
    assert.equal(answerWords("export", bad), null, JSON.stringify(bad));
  }
  for (const bad of [{ added: 1, updated: 0 }, { added: 1, updated: null, points: 0 }, { added: 1e12, updated: 0, points: 0 }]) {
    assert.equal(answerWords("import", bad), null, JSON.stringify(bad));
  }
  // A path is never shown, whatever an answer holds.
  assert.equal(answerWords("export", { favourites: 1, points: 2, path: "C:\\Users\\someone\\f.json.gz" }),
    "Exported 1 favourite and 2 positions.");
});

test("Cancel, and whether an import changed anything", () => {
  assert.equal(answerWords("export", { cancelled: true, said: "anything" }), CANCELLED_WORDS.export);
  assert.equal(answerWords("import", { cancelled: true }), CANCELLED_WORDS.import);
  assert.equal(CANCELLED_WORDS.export, "Not exported: the Save box was closed.");
  assert.equal(importChanged({ added: 0, updated: 0, points: 3 }), true);
  assert.equal(importChanged({ added: 0, updated: 0, points: 0 }), false);
  assert.equal(importChanged({ cancelled: true }), false);
  assert.equal(importChanged(null), false);
});

test("the waiting words and refusals", () => {
  assert.equal(waitingWords("export"), SAVE_WAIT_WORDS);
  assert.equal(waitingWords("import"), OPEN_WAIT_WORDS);
  assert.equal(refusedWords("Export is only available in the app's own window.", 409),
    "Export is only available in the app's own window.");
  assert.equal(refusedWords("two\nlines", 400), "two lines");
  assert.equal(refusedWords(null, 500), "The engine refused this (500).");
  assert.equal(refusedWords(undefined, null), NO_ENGINE_WORDS);
  assert.equal(refusedWords("x".repeat(400), 400).length, 300);
  assert.equal(EXPORT_WORDS, "Export favourites…");
  assert.equal(IMPORT_WORDS, "Import favourites…");
});
