// Tests of the TL;DR's plain rules: the engine's answers checked, the labels, the reasons in plain words, the
// working words and the Settings words. Run with "npm test". Every name and word here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import { windowsSize } from "./settingslogic";
import {
  cleanTldr, cleanTldrModels, modelOption, modelStateWords, POLL_FOR_MS, POLL_MS, READING, SLOW, sourcesWords,
  tldrFailure, tldrLabel, tldrWhy, tldrWorking, WRITING,
} from "./tldrlogic";

const ID = "n:fake-alerts:0000000000b1";
const answer = (more: Record<string, unknown> = {}) => ({
  id: ID, state: "done", step: null, since: null, kind: "ai", from: "held", text: "Made-up summary one.",
  model: "qwen2.5:3b", publisher: "Test alerts", credit: "", reason: null, ...more,
});

test("an answer is checked field by field", () => {
  const done = cleanTldr(answer());
  assert.ok(done);
  assert.equal(done.text, "Made-up summary one.");
  assert.equal(done.model, "qwen2.5:3b");
  for (const bad of [null, "done", [], { ...answer(), id: "not an id" }, { ...answer(), state: "finished" },
    { ...answer(), from: "elsewhere" }, { ...answer(), from: undefined }]) {
    assert.equal(cleanTldr(bad), null, JSON.stringify(bad));
  }
  // A summary or an extract without its text is no answer; "done" with kind null is: nothing to add.
  assert.equal(cleanTldr(answer({ text: null })), null);
  assert.equal(cleanTldr(answer({ kind: "extract", text: "   " })), null);
  const nothing = cleanTldr(answer({ kind: null, text: null, reason: "ollama-absent" }));
  assert.ok(nothing);
  assert.equal(nothing.kind, null);
  assert.equal(nothing.text, null);
  // Long texts are cut: 400 characters of a summary, 350 of an extract; control characters go.
  assert.equal(cleanTldr(answer({ text: "a".repeat(900) }))!.text!.length, 400);
  assert.equal(cleanTldr(answer({ kind: "extract", text: "b".repeat(900) }))!.text!.length, 350);
  assert.equal(cleanTldr(answer({ text: "One\u0000two‮three" }))!.text, "One two three");
  assert.equal(cleanTldr(answer({ model: "m".repeat(200) }))!.model!.length, 60);
  assert.equal(cleanTldr(answer({ publisher: "p".repeat(200) }))!.publisher.length, 80);
  // Markup stays as characters: the window shows it as text.
  assert.equal(cleanTldr(answer({ text: "<b>Made-up</b> & <img src=x>" }))!.text, "<b>Made-up</b> & <img src=x>");
  // Unknown reasons are dropped; a working answer keeps its step and whole seconds only.
  assert.equal(cleanTldr(answer({ kind: "extract", reason: "made-up-code" }))!.reason, null);
  const working = cleanTldr(answer({ state: "working", step: "writing", since: 9, kind: null, text: null }));
  assert.deepEqual([working!.step, working!.since, working!.text], ["writing", 9, null]);
  assert.equal(cleanTldr(answer({ state: "working", step: "writing", since: 2.5 }))!.since, null);
  assert.equal(cleanTldr(answer({ state: "working", step: "writing", since: 9999 }))!.since, null);
  assert.equal(cleanTldr(answer({ state: "working", step: "dreaming" }))!.step, null);
  const failed = cleanTldr(answer({ state: "failed", kind: null, text: "never shown", reason: "failed" }));
  assert.deepEqual([failed!.text, failed!.reason], [null, "failed"]);
});

test("the labels say who wrote it", () => {
  assert.equal(tldrLabel({ kind: "ai", model: "qwen2.5:3b", publisher: "UKMTO" }, "page"),
    "Summary written on this PC by qwen2.5:3b (local AI). It may contain mistakes.");
  assert.equal(tldrLabel({ kind: "ai", model: null, publisher: "UKMTO" }, "page"),
    "Summary written on this PC by a local AI. It may contain mistakes.");
  assert.equal(tldrLabel({ kind: "extract", model: null, publisher: "UKMTO" }, "held"),
    "Opening lines of the notice below, from UKMTO.");
  assert.equal(tldrLabel({ kind: "extract", model: null, publisher: "the MAIB" }, "page"),
    "Opening lines of the notice from the MAIB.");
});

test("every reason has its words; why the AI was not used only while it is switched on", () => {
  for (const reason of ["ollama-absent", "ollama-elsewhere", "no-model", "model-missing", "ai-slow", "ai-failed",
    "ai-busy"] as const) {
    assert.ok(tldrWhy(reason, true).endsWith("."), reason);
    assert.equal(tldrWhy(reason, false), "", reason);
  }
  assert.equal(tldrWhy("ollama-absent", true), "No local AI (Ollama) is running on this PC.");
  assert.equal(tldrWhy(null, true), "");
  for (const reason of ["robots", "robots-unreadable", "moved", "not-allowed", "too-big", "unreachable", "not-a-page",
    "too-little", "failed"] as const) {
    assert.ok(tldrFailure(reason).endsWith("."), reason);
  }
  assert.equal(tldrFailure("robots"), "This site asks apps not to read this page, so there is no TL;DR.");
  assert.equal(tldrFailure("failed"), "The page could not be read.");
  assert.equal(tldrFailure("moved"), tldrFailure("not-allowed"));
  assert.equal(tldrFailure(null), "The page could not be read.");
});

test("the working words: reading, then writing, and the slow line after 8 seconds of writing", () => {
  assert.deepEqual(tldrWorking("reading", 20), [READING, ""]);
  assert.deepEqual(tldrWorking("writing", 0), [WRITING, ""]);
  assert.deepEqual(tldrWorking("writing", 7), [WRITING, ""]);
  assert.deepEqual(tldrWorking("writing", 8), [WRITING, SLOW]);
  assert.deepEqual(tldrWorking(null, 30), [WRITING, ""]);
  assert.equal(POLL_MS, 700);
  assert.equal(POLL_FOR_MS, 90_000);
});

test("Settings: the models, how Ollama stands, and which sources", () => {
  const models = cleanTldrModels({
    ollama: "running", automatic: "qwen2.5:3b", sources: ["UKMTO", "", 5, "EMSA"],
    models: [{ name: "qwen2.5:3b", bytes: 1_929_912_432 }, { name: "qwen2.5:3b", bytes: 1 }, { name: "bad name!" },
      { name: "custom-helper:latest", bytes: -5 }, "nothing"],
  });
  assert.ok(models);
  assert.deepEqual(models.models, [{ name: "qwen2.5:3b", bytes: 1_929_912_432 }, { name: "custom-helper:latest", bytes: 0 }]);
  assert.deepEqual(models.sources, ["UKMTO", "EMSA"]);
  assert.equal(cleanTldrModels({ ollama: "maybe" }), null);
  assert.equal(cleanTldrModels({ ...models, automatic: "not-listed:1b" })!.automatic, null);
  assert.equal(modelOption("qwen2.5:3b", 1_929_912_432), `qwen2.5:3b (${windowsSize(1_929_912_432)})`);
  assert.equal(modelOption("custom-helper:latest", 0), "custom-helper:latest");
  assert.equal(modelStateWords(models), "Ollama is running. Automatic uses qwen2.5:3b.");
  assert.equal(modelStateWords({ ...models, automatic: null }),
    "Ollama is running, but none of its models suits Automatic. Choose one here.");
  assert.equal(modelStateWords({ ...models, ollama: "absent" }), "Ollama is not running on this PC.");
  assert.equal(modelStateWords({ ...models, ollama: "elsewhere" }),
    "Ollama is set to run on another computer, so it is not used.");
  const start = "When you open an official notice that has enough text, a short TL;DR can show above its Open button. ";
  assert.equal(sourcesWords([]), `${start}It can come from official sources. Press stories never get one.`);
  assert.equal(sourcesWords(["Test alerts"]), `${start}It can come from Test alerts. Press stories never get one.`);
  assert.equal(sourcesWords(["UKMTO", "NGA"]), `${start}It can come from UKMTO and NGA. Press stories never get one.`);
  assert.equal(sourcesWords(["UKMTO", "NGA", "NOAA"]),
    `${start}It can come from UKMTO, NGA and NOAA. Press stories never get one.`);
});
