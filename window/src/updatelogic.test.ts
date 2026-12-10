// Tests of the update line and Settings > About's words. Run with "npm test".
// Every version, size and folder here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { UpdateJob, UpdateState } from "./protocol";
import {
  aboutResult, CHECK_ABOUT_WORDS, cleanUpdate, cleanUpdateJob, copyWords, DEVELOPER_WORDS, isNewer, jobBrief, jobShare,
  jobWords, leftWords, LINE_FORMS, lineForm, notUpdatedBrief, notUpdatedWords, OFFER_MOST_LINES, offered, offerNotes,
  plainLine, showsInstall, showsWhatsNew, updateLine,
  versionParts, whenWords,
} from "./updatelogic";
import type { LineForm } from "./updatelogic";

/** A moment on this PC's clock, as Unix seconds. */
const at = (day: number, hour: number, minute: number): number => new Date(2026, 11, day, hour, minute).getTime() / 1000;
const NOW = new Date(2026, 11, 4, 18, 0);

function update(over: Partial<UpdateState> = {}): UpdateState {
  return {
    current: "0.2.0", installed: true, folder: "%LOCALAPPDATA%\\Programs\\Planeteer-MAATS", on: true,
    check: "available", checked_at: at(4, 16, 40), next_at: at(5, 16, 40),
    latest: { version: "0.2.1", size: 16_200_000, notes: null }, dismissed: null,
    can_update: true, failed: null, job: null, after_update: null, not_updated: null, ...over,
  };
}

function job(over: Partial<UpdateJob> = {}): UpdateJob {
  return { version: "0.2.1", state: "running", step: "Downloading", done: 6_400_000, total: 16_200_000, speed: 500_000,
    left_s: 19, line: "", ...over };
}

/** The line's parts every kind has, for comparing only what matters. */
const NO_BUTTONS = { brief: "", whatsNew: null, whatsNewShort: "", install: null, later: null, close: false, share: null };

test("versions are compared as numbers, and only a strictly newer one counts", () => {
  assert.deepEqual(versionParts("0.10.3"), [0, 10, 3]);
  assert.equal(versionParts("v0.2.0"), null);
  assert.equal(versionParts("0.2"), null);
  assert.equal(versionParts(2), null);
  assert.ok(isNewer("0.10.0", "0.9.9"));
  assert.ok(isNewer("1.0.0", "0.99.99"));
  assert.ok(!isNewer("0.2.0", "0.2.0"));
  assert.ok(!isNewer("0.1.9", "0.2.0"), "never a downgrade");
  assert.ok(!isNewer("latest", "0.2.0"));
});

test("the engine's answer is checked before it is used", () => {
  const good = { ...update() };
  assert.deepEqual(cleanUpdate(good), update());
  assert.deepEqual(cleanUpdate({ ...good, job: job(), not_updated: { version: "0.2.1", why: "busy" } })?.job, job());
  assert.equal(cleanUpdate({ ...good, job: { ...job(), step: "Hacking" } })?.job, null);
  assert.equal(cleanUpdate({ ...good, job: job({ done: -1 }) })?.job, null);
  assert.equal(cleanUpdateJob(job({ line: "a\n  b" }))?.line, "a b");
  assert.equal(cleanUpdate({ ...good, not_updated: { version: "0.2.1", why: "because" } })?.not_updated, null);
  assert.equal(cleanUpdate({ ...good, after_update: "<i>0.2.1</i>" })?.after_update, null);
  // Update only for an installed copy with a version on offer, whatever it is sent.
  assert.equal(cleanUpdate({ ...good, installed: false })?.can_update, false);
  assert.equal(cleanUpdate({ ...good, latest: null })?.can_update, false);
  assert.equal(cleanUpdate({ ...good, can_update: "yes" })?.can_update, false);
  assert.equal(cleanUpdate(null), null);
  assert.equal(cleanUpdate({ ...good, current: "v0.2.0" }), null);
  assert.equal(cleanUpdate({ ...good, check: "hacked" }), null);
  assert.equal(cleanUpdate({ ...good, installed: "yes" }), null);
  // Parts that cannot be read are dropped, not trusted.
  assert.equal(cleanUpdate({ ...good, latest: { version: "soon", size: 1 } })?.latest, null);
  assert.equal(cleanUpdate({ ...good, latest: { version: "0.2.1", size: -5 } })?.latest, null);
  assert.equal(cleanUpdate({ ...good, dismissed: "<b>0.2.1</b>" })?.dismissed, null);
  assert.equal(cleanUpdate({ ...good, checked_at: "today" })?.checked_at, null);
  assert.equal(cleanUpdate({ ...good, folder: "x".repeat(300) })?.folder, null);
  // A developer copy names no folder, whatever it is sent.
  assert.equal(cleanUpdate({ ...good, installed: false })?.folder, null);
});

test("the line shows a newer version until Later is said to it, and again for a newer one", () => {
  assert.deepEqual(updateLine(update()), {
    ...NO_BUTTONS, kind: "offer", words: "Version 0.2.1 is available", version: "0.2.1", key: "offer:0.2.1",
    whatsNew: "What's new", whatsNewShort: "0.2.1 is out", install: "Update", later: "Later",
    tip: "You have 0.2.0. Update downloads 0.2.1 and restarts the app on it: your maps, settings and keys stay.",
  });
  assert.equal(updateLine(update({ dismissed: "0.2.1" })), null, "Later hides it");
  assert.equal(updateLine(update({ dismissed: "0.3.0" })), null, "Later to a newer one hides an older one too");
  assert.equal(updateLine(update({ dismissed: "0.2.0" }))?.version, "0.2.1", "a newer version shows again");
  assert.equal(updateLine(update({ latest: { version: "0.2.0", size: 1, notes: null } })), null, "never the same version");
  assert.equal(updateLine(update({ latest: { version: "0.1.0", size: 1, notes: null } })), null, "never an older one");
  for (const check of ["off", "never", "newest", "none"] as const) {
    assert.equal(updateLine(update({ check })), null, check);
  }
  // While Check now asks again the line stays (the engine keeps `latest` then), so that it does not blink;
  // and when the next question got no answer or a "wait", the version found before is still there.
  for (const check of ["checking", "wait", "offline"] as const) {
    assert.equal(updateLine(update({ check }))?.version, "0.2.1", check);
    assert.equal(updateLine(update({ check, latest: null })), null, check);
    assert.equal(updateLine(update({ check, dismissed: "0.2.1" })), null, `${check}, after Later`);
  }
  assert.equal(updateLine(null), null);
});

test("a developer copy is told the version is on GitHub, with no way to replace itself", () => {
  const line = updateLine(update({ installed: false, folder: null, can_update: false }));
  assert.equal(line?.words, "Version 0.2.1 is on GitHub");
  assert.equal(line?.install, null, "no Update button");
  assert.match(line?.tip ?? "", /git pull and a rebuild/);
  assert.ok(!showsInstall(update({ installed: false, can_update: false })));
  assert.equal(copyWords(update({ installed: false, folder: null })), DEVELOPER_WORDS);
  // The way to update it is said once, in the line above (DEVELOPER_WORDS), not again here.
  assert.equal(aboutResult(update({ installed: false }), NOW), "Version 0.2.1 is on GitHub.");
});

test("About says where the program is and what the last check found, on this PC's clock", () => {
  assert.equal(copyWords(update()), "Installed in %LOCALAPPDATA%\\Programs\\Planeteer-MAATS");
  assert.equal(aboutResult(update(), NOW), "Version 0.2.1 is available (15.4 MB). Update downloads it and restarts "
    + "the app on it: your maps, settings and keys stay.");
  assert.equal(aboutResult(update({ check: "newest", latest: null }), NOW),
    "You have the newest version (checked today at 16:40).");
  assert.equal(aboutResult(update({ check: "none", latest: null, checked_at: at(3, 9, 5) }), NOW),
    "No version has been published yet (checked yesterday at 09:05).");
  assert.equal(aboutResult(update({ check: "wait", next_at: at(4, 19, 5), latest: null }), NOW),
    "GitHub asks us to wait; next try today at 19:05.");
  assert.equal(aboutResult(update({ check: "offline", next_at: at(5, 0, 40), latest: null }), NOW),
    "Could not reach GitHub; next try tomorrow at 00:40.");
  assert.equal(aboutResult(update({ check: "offline", next_at: null, latest: null }), NOW),
    "Could not reach GitHub; try again later.");
  // A version found before stays said when the next question fails.
  assert.equal(aboutResult(update({ check: "offline", next_at: at(5, 0, 40) }), NOW), "Version 0.2.1 is available "
    + "(15.4 MB). Update downloads it and restarts the app on it: your maps, settings and keys stay. "
    + "Could not reach GitHub; next try tomorrow at 00:40.");
  assert.equal(aboutResult(update({ check: "wait", next_at: at(4, 19, 5), installed: false }), NOW),
    "Version 0.2.1 is on GitHub. GitHub asks us to wait; next try today at 19:05.");
  assert.equal(aboutResult(update({ check: "off", on: false }), NOW), "Checking is off.");
  assert.equal(aboutResult(update({ check: "checking" }), NOW), "Asking GitHub…");
  assert.equal(aboutResult(update({ check: "never", checked_at: null, next_at: at(4, 18, 1) }), NOW),
    "Not checked yet; the first check is today at 18:01.");
  assert.equal(aboutResult(update({ check: "never", checked_at: null, next_at: null }), NOW), "Not checked yet.");
  assert.equal(whenWords(at(1, 7, 3), NOW), "on 1 Dec at 07:03");
  assert.equal(aboutResult(null, NOW), "");
});

test("What's new is offered only with a newer version, and the sentence says what GitHub sees", () => {
  assert.ok(showsWhatsNew(update()));
  assert.ok(showsWhatsNew(update({ dismissed: "0.2.1" })), "About still offers it after Later");
  assert.ok(!showsWhatsNew(update({ check: "newest" })));
  assert.equal(offered(update({ latest: null })), null);
  assert.match(CHECK_ABOUT_WORDS, /^Once a day the app asks GitHub whether there is a newer version\. GitHub sees your internet address and the app's version, nothing else\.$/);
});

test("while the update runs, the line is its progress, with a bar and no buttons", () => {
  const running = update({ job: job(), can_update: false });
  const line = updateLine(running);
  assert.deepEqual(line, {
    ...NO_BUTTONS, kind: "job", words: "Downloading 0.2.1 · 6.10 MB of 15.4 MB · about 20 s left",
    brief: "Downloading 0.2.1", version: "0.2.1", key: "job:0.2.1", share: 6_400_000 / 16_200_000,
    tip: "Downloading 0.2.1 · 6.10 MB of 15.4 MB · about 20 s left. The app closes and opens again on 0.2.1; "
      + "your maps, settings and keys stay.",
  });
  assert.equal(jobWords(job({ step: "Checking the disk" })), "Getting ready to download 0.2.1");
  assert.equal(jobWords(job({ step: "Checking the download" })), "Checking the download of 0.2.1");
  assert.equal(jobWords(job({ step: "Unpacking" })), "Unpacking 0.2.1");
  assert.equal(jobWords(job({ step: "Restarting" })), "Restarting on 0.2.1…");
  assert.equal(jobWords(job({ left_s: null })), "Downloading 0.2.1 · 6.10 MB of 15.4 MB");
  // The short words always say what happens, and to which version.
  assert.equal(jobBrief(job({ step: "Checking the disk" })), "Getting 0.2.1 ready");
  assert.equal(jobBrief(job({ step: "Checking the download" })), "Checking 0.2.1");
  assert.equal(jobBrief(job({ step: "Unpacking" })), "Unpacking 0.2.1");
  assert.equal(jobBrief(job({ step: "Restarting", line: "Restarting on 0.2.1…" })), "Restarting on 0.2.1…");
  assert.equal(updateLine(update({ job: job({ step: "Restarting", line: "Restarting on 0.2.1…" }) }))?.tip,
    "Restarting on 0.2.1… The app closes and opens again on 0.2.1; your maps, settings and keys stay.");
  // The app did not close by itself: the engine asks the user to close it.
  const stuck = job({ step: "Restarting", line: "Planeteer - MAATS did not close by itself. Close it to finish the update to 0.2.1." });
  assert.equal(jobWords(stuck), "Planeteer - MAATS did not close by itself. Close it to finish the update to 0.2.1.");
  assert.equal(jobBrief(stuck), "Close the app to finish");
  assert.equal(updateLine(update({ job: stuck }))?.tip, stuck.line);
  assert.equal(aboutResult(update({ job: stuck }), NOW), stuck.line);
  assert.equal(jobShare(job({ step: "Checking the disk" })), 0);
  assert.equal(jobShare(job({ step: "Unpacking" })), 1);
  assert.equal(leftWords(2), "about 5 s left");
  assert.equal(leftWords(95), "about 2 min left");
  assert.equal(aboutResult(running, NOW), "Downloading 0.2.1 · 6.10 MB of 15.4 MB · about 20 s left.");
  assert.equal(aboutResult(update({ job: job({ step: "Restarting" }) }), NOW), "Restarting on 0.2.1…");
  assert.ok(!showsInstall(running));
});

test("an update that stopped says why, offers to try again, and closes with the cross", () => {
  const why = "The update stopped: there is not enough free disk space. Nothing was changed.";
  const stopped = update({ job: job({ state: "failed", line: why }) });
  const line = updateLine(stopped);
  assert.equal(line?.kind, "stopped");
  assert.equal(line?.words, why);
  assert.equal(line?.brief, "Update to 0.2.1 stopped");
  assert.equal(line?.install, "Try again");
  assert.equal(line?.close, true);
  assert.equal(aboutResult(stopped, NOW), why);
  // Closed: the version is offered again as before.
  assert.equal(updateLine(stopped, new Set([line!.key]))?.kind, "offer");
  // The made-up job of --source fake ends with its own sentence, and nothing to try again.
  const made = updateLine(update({ job: job({ state: "done", line: "Test data: nothing was installed." }) }));
  assert.equal(made?.words, "Test data: nothing was installed.");
  assert.equal(made?.brief, "Nothing installed (test)");
  assert.equal(made?.install, null);
});

test("a download running is asked about before Update stops it", () => {
  const line = updateLine(update(), new Set(), "0.2.1");
  assert.equal(line?.kind, "ask");
  assert.equal(line?.words, "A download is running. Updating now stops it; you can start it again afterwards.");
  assert.equal(line?.install, "Update now");
  assert.equal(line?.later, "Not now");
  assert.equal(updateLine(update(), new Set(), "0.2.0")?.kind, "offer", "a question about another version is gone");
});

test("after an update: the new version says so once; an update that did not happen says why", () => {
  const updated = update({ current: "0.2.1", after_update: "0.2.1", latest: null, check: "newest" });
  const line = updateLine(updated);
  assert.equal(line?.kind, "updated");
  assert.equal(line?.words, "Updated to 0.2.1");
  assert.equal(line?.whatsNew, "What's new");
  assert.equal(updateLine(updated, new Set(["updated:0.2.1"])), null, "closed with the cross");
  assert.equal(aboutResult(updated, NOW), "Updated to 0.2.1. You have the newest version (checked today at 16:40).");

  const failed = update({ can_update: false, failed: "0.2.1", not_updated: { version: "0.2.1", why: "start" } });
  const note = updateLine(failed);
  assert.equal(note?.kind, "not-updated");
  assert.equal(note?.words, "The update to 0.2.1 did not start; you are still on 0.2.0. Nothing of yours was changed.");
  assert.equal(note?.whatsNew, "Download it by hand");
  // The short words keep the reason, and the button's short word says what it gives.
  assert.equal(note?.brief, "0.2.1 did not start");
  assert.equal(note?.whatsNewShort, "Get the zip");
  assert.equal(note?.install, null);
  const briefs = (["busy", "closed", "refused"] as const).map((why) => updateLine(update({ not_updated: { version: "0.2.1", why } }))?.brief);
  assert.deepEqual(briefs, ["0.2.1: program in use", "0.2.1: app did not close", "0.2.1 not installed"]);
  assert.equal(notUpdatedBrief({ version: "0.2.1", why: "start" }), "0.2.1 did not start");
  // Its tooltip has the whole sentence (the forms with less room show only the short words).
  assert.match(note?.tip ?? "", /^The update to 0\.2\.1 did not start; .* Its page on GitHub has the zip/);
  // Closed: the version is still offered, but not as Update (only What's new and the zip by hand).
  const after = updateLine(failed, new Set([note!.key]));
  assert.equal(after?.kind, "offer");
  assert.equal(after?.install, null);
  assert.match(after?.tip ?? "", /did not start before: download the zip from its page and run Install/);
  assert.equal(aboutResult(update({ can_update: false, failed: "0.2.1", check: "available" }), NOW),
    "Version 0.2.1 is available (15.4 MB). Its update did not start before: download it by hand from its page and "
    + "run Install; your maps, settings and keys stay.");
  assert.equal(notUpdatedWords(update({ not_updated: { version: "0.2.1", why: "busy" } })), "The update to 0.2.1 could "
    + "not be put in place: something was still using the program (another Planeteer - MAATS window, or a folder "
    + "window open in it). Close it, then press Update again. You are still on 0.2.0; nothing was changed.");
  assert.equal(notUpdatedWords(update({ not_updated: { version: "0.2.1", why: "closed" } })), "The update to 0.2.1 was "
    + "not put in place: the app did not close in time. Nothing was changed. You can try again.");
  assert.equal(updateLine(update({ not_updated: { version: "0.2.1", why: "busy" } }))?.whatsNew, "What's new");
});

test("the line takes the widest form that fits, and waits for room when none does", () => {
  assert.deepEqual([...LINE_FORMS], ["full", "short", "icon", "bare"]);
  const tried: string[] = [];
  /** Room for the forms from `widest` down; with the weather's words shortened, for `lenient` too. */
  const room = (widest: LineForm | null, lenient: LineForm | null = null) => (form: LineForm, wordsMayGo: boolean): boolean => {
    tried.push(`${form}${wordsMayGo ? "+" : ""}`);
    const upTo = wordsMayGo ? lenient : widest;
    return upTo !== null && LINE_FORMS.indexOf(form) >= LINE_FORMS.indexOf(upTo);
  };
  assert.equal(lineForm(room("full")), "full");
  assert.equal(lineForm(room("short")), "short");
  assert.equal(lineForm(room("icon")), "icon");
  tried.length = 0;
  assert.equal(lineForm(room("short", "full")), "short", "the weather's words never give way while a form fits without");
  assert.deepEqual(tried, ["full", "short"]);
  tried.length = 0;
  // Only the smallest forms may shorten the weather's words, and only as the last way.
  assert.equal(lineForm(room(null, "full")), "icon");
  assert.deepEqual(tried, ["full", "short", "icon", "icon+"], "every form is tried, widest first");
  // A note's short words are dropped ("bare": the arrow and the cross alone) only when nothing else fits.
  tried.length = 0;
  assert.equal(lineForm(room(null, "bare")), "bare");
  assert.deepEqual(tried, ["full", "short", "icon", "icon+", "bare+"]);
  assert.equal(lineForm(room(null, null)), null, "no room at all: the line waits");
});

test("an offered version's notes from GitHub are kept only as a few plain lines", () => {
  const notes = ["Panels slide in and out.", "The time at the middle of the map is at the top right."];
  assert.deepEqual(cleanUpdate({ ...update(), latest: { version: "0.2.1", size: 1, notes } })?.latest,
    { version: "0.2.1", size: 1, notes });
  assert.equal(cleanUpdate({ ...update(), latest: { version: "0.2.1", size: 1 } })?.latest?.notes, null, "none sent");
  assert.equal(cleanUpdate({ ...update(), latest: { version: "0.2.1", size: 1, notes: "<b>x</b>" } })?.latest?.notes, null);
  assert.equal(offerNotes([]), null);
  assert.equal(offerNotes([" ", 5, null]), null, "nothing readable is none");
  assert.deepEqual(offerNotes(["a", 5, "b"]), ["a", "b"], "only text is kept");
  assert.equal(offerNotes(Array.from({ length: 20 }, (_, i) => `Line ${i}`))?.length, OFFER_MOST_LINES);
  // Text stays text: what looks like markup is kept as the characters it is, and the window shows it so.
  assert.deepEqual(offerNotes(["<img src=x onerror=alert(1)>"]), ["<img src=x onerror=alert(1)>"]);
});

test("someone else's line is made plain: one line, no hidden characters, cut short", () => {
  assert.equal(plainLine("  two\n lines\tand  tabs  "), "two lines and tabs");
  // Bidi marks and overrides, zero-width characters, controls and lone surrogates are dropped.
  assert.equal(plainLine("abc\u202Edef\u200B\u2066g\u0007h\uD800i"), "abcdefghi");
  assert.equal(plainLine("x".repeat(500)).length, 200);
  assert.ok(plainLine("x".repeat(500)).endsWith("…"));
  assert.equal(plainLine("word ".repeat(10), 12), "word word w…");
  assert.equal(plainLine(42), "");
  assert.equal(plainLine(null), "");
});
