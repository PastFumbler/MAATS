// Tests of the update line and Settings > About's words. Run with "npm test".
// Every version, size and folder here is made up.

import assert from "node:assert/strict";
import { test } from "node:test";

import type { UpdateState } from "./protocol";
import {
  aboutResult, CHECK_ABOUT_WORDS, cleanUpdate, copyWords, DEVELOPER_WORDS, isNewer, LINE_FORMS, lineForm, offered,
  showsWhatsNew, updateLine, versionParts, whenWords,
} from "./updatelogic";
import type { LineForm } from "./updatelogic";

/** A moment on this PC's clock, as Unix seconds. */
const at = (day: number, hour: number, minute: number): number => new Date(2026, 11, day, hour, minute).getTime() / 1000;
const NOW = new Date(2026, 11, 4, 18, 0);

function update(over: Partial<UpdateState> = {}): UpdateState {
  return {
    current: "0.2.0", installed: true, folder: "%LOCALAPPDATA%\\Programs\\Planitir-MAATS", on: true,
    check: "available", checked_at: at(4, 16, 40), next_at: at(5, 16, 40),
    latest: { version: "0.2.1", size: 16_200_000 }, dismissed: null, ...over,
  };
}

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
  const good = { ...update(), failed: null, job: null, after_update: null };
  assert.deepEqual(cleanUpdate(good), update());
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
    words: "Version 0.2.1 is available", version: "0.2.1", short: "0.2.1 is out",
    tip: "You have 0.2.0. Download the new zip from the project's page and run Install: your maps, settings and keys stay.",
  });
  assert.equal(updateLine(update({ dismissed: "0.2.1" })), null, "Later hides it");
  assert.equal(updateLine(update({ dismissed: "0.3.0" })), null, "Later to a newer one hides an older one too");
  assert.equal(updateLine(update({ dismissed: "0.2.0" }))?.version, "0.2.1", "a newer version shows again");
  assert.equal(updateLine(update({ latest: { version: "0.2.0", size: 1 } })), null, "never the same version");
  assert.equal(updateLine(update({ latest: { version: "0.1.0", size: 1 } })), null, "never an older one");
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
  const line = updateLine(update({ installed: false, folder: null }));
  assert.equal(line?.words, "Version 0.2.1 is on GitHub");
  assert.match(line?.tip ?? "", /git pull and a rebuild/);
  assert.equal(copyWords(update({ installed: false, folder: null })), DEVELOPER_WORDS);
  // The way to update it is said once, in the line above (DEVELOPER_WORDS), not again here.
  assert.equal(aboutResult(update({ installed: false }), NOW), "Version 0.2.1 is on GitHub.");
});

test("About says where the program is and what the last check found, on this PC's clock", () => {
  assert.equal(copyWords(update()), "Installed in %LOCALAPPDATA%\\Programs\\Planitir-MAATS");
  assert.equal(aboutResult(update(), NOW), "Version 0.2.1 is available (15.4 MB). Download it from the project's page "
    + "and run Install: your maps, settings and keys stay.");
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
    + "(15.4 MB). Download it from the project's page and run Install: your maps, settings and keys stay. "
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

test("the line takes the widest form that fits, and waits for room when none does", () => {
  assert.deepEqual([...LINE_FORMS], ["full", "short", "icon"]);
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
  // Only the arrow and the cross may shorten the weather's words, and only as the last way.
  assert.equal(lineForm(room(null, "full")), "icon");
  assert.deepEqual(tried, ["full", "short", "icon", "icon+"], "every form is tried, widest first");
  assert.equal(lineForm(room(null, null)), null, "no room at all: the line waits");
});
