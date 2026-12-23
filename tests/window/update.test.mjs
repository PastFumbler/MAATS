// Knowing about updates in the window (docs/ARCHITECTURE.md, "Installing",
// "Knowing about updates"): the real page in headless Edge against the real
// engine with --source fake, in a scratch data folder of its own (a copy of the
// test map pack), deleted at the end.
//
// With --source fake the engine never asks by itself, and "Check now" gets a
// made-up answer: version 9.9.9 is on GitHub. Nothing leaves this PC: the
// engine contacts nothing, and POST /api/open {"link": "release"} is answered
// by the test (204, the body checked), because the engine would open a real
// browser tab on this PC. This copy is a developer copy (set up from the
// source), so the line says "is on GitHub" and offers no Update button.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/update/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "update";
const VIEWPORT = { width: 1366, height: 768 };

let port, home, engine, browser, page, external, errors;
/** The bodies of POST /api/open the page sent (answered by the test). */
const opened = [];

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", async (route, request) => {
    opened.push({ body: JSON.parse(request.postData() || "{}"), page: request.headers()["x-maats-page"] ?? null });
    return route.fulfill({ status: 204 });
  });
}

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const update = () => page.evaluate(async () => (await (await fetch("/api/update", { headers: { "X-MAATS-Page": "1" } })).json()));

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/**
 * The line as it stands in the Alert slot at the top of the map (ui/slots.ts): whether it shows and where,
 * whether the slot is narrow (under 400 px at the 13 px unit: the short words), what is drawn of it, and
 * whether the top bar, which it left, is as it would be without it.
 */
function measureLine(p) {
  return p.evaluate(() => {
    const slot = document.getElementById("slot-alert");
    const line = document.getElementById("update-line");
    const strip = document.getElementById("strip-top");
    const box = (node) => node.getBoundingClientRect();
    const drawn = (node) => node.checkVisibility() && box(node).width > 0;
    const words = document.getElementById("update-words");
    const map = box(document.getElementById("map"));
    const own = box(line);
    const widths = () => [...strip.children].map((part) => box(part).width);
    const seen = {
      shown: !line.hidden && drawn(line), holder: line.parentElement.id, shows: window.__maats.slots.alert()?.shows ?? null,
      narrow: slot.dataset.narrow === "true", width: own.width, height: own.height,
      scale: parseFloat(getComputedStyle(document.documentElement).fontSize) / 13,
      inMap: own.left >= map.left && own.right <= map.right + 0.5 && own.top >= map.top && own.top >= box(strip).bottom - 0.5,
      stripScrolls: strip.scrollWidth > strip.clientWidth + 1,
      clockInside: box(strip.querySelector(".clock")).right <= box(strip).right + 0.5,
      wordsShown: drawn(words), briefShown: drawn(document.getElementById("update-brief")),
      // Long words run on to a second or third line (the line grows with them); they are never cut.
      wordsCut: drawn(words) && (words.scrollHeight > words.clientHeight + 1 || words.scrollWidth > words.clientWidth + 1
        || box(words).bottom > own.bottom || box(words).top < own.top),
      // What each button in sight reads. (Update and the note's cross are hidden in a developer copy.)
      buttonWords: [...line.querySelectorAll("button")].filter((button) => !button.hidden)
        .map((button) => [...button.querySelectorAll(".update-long, .update-short")]
        .filter((part) => getComputedStyle(part).display !== "none").map((part) => part.textContent).join("")),
      buttonsInside: [...line.querySelectorAll("button")].filter(drawn).every((button) => box(button).right <= own.right + 0.5 && box(button).left >= own.left),
      said: document.getElementById("update-said").textContent,
    };
    // The top bar with the line and without it: the line takes nothing from it any more.
    const withLine = widths();
    line.hidden = true;
    const without = widths();
    line.hidden = !seen.shown;
    seen.barChanged = withLine.some((width, at) => Math.abs(width - without[at]) > 0.5);
    return seen;
  });
}

async function openAbout() {
  if (!(await visible("#settings-panel"))) await page.click("#settings-open");
  await page.click("#settings-tab-about");
  await page.waitForSelector("#settings-about", { state: "visible" });
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-update-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 50], zoom: 4 }));
  await mapSettled(page);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: nothing is asked by itself: no line, and About says so", async () => {
  await sleep(1500);
  assert.ok(!(await visible("#update-line")), "the line showed without anybody asking");
  assert.equal((await update()).check, "never");
  await openAbout();
  assert.equal(await text("#settings-copy"),
    "Developer copy, set up from the source: update it with git pull and a rebuild.");
  assert.equal(await page.getAttribute("#settings-check-updates", "aria-checked"), "true");
  assert.equal(await text("#settings-check-updates-note"), "Once a day the app asks GitHub whether there is a newer "
    + "version. GitHub sees your internet address and the app's version, nothing else.");
  assert.equal(await text("#settings-update-result"), "Not checked yet.");
  assert.ok(!(await visible("#settings-update-whatsnew")));
});

test("b: Check now finds the made-up 9.9.9: About and the line at the top of the map say so, with no Update button", async () => {
  await openAbout();
  await page.click("#settings-update-check");
  await until(async () => (await text("#settings-update-result")).startsWith("Version 9.9.9"),
    async () => `About never said 9.9.9: ${await text("#settings-update-result")}`);
  // (The way to update a developer copy is said once, in the line above it.)
  assert.equal(await text("#settings-update-result"), "Version 9.9.9 is on GitHub.");
  assert.ok(await visible("#settings-update-whatsnew"));
  await page.waitForSelector("#update-line", { state: "visible" });
  assert.equal(await text("#update-words"), "Version 9.9.9 is on GitHub");
  assert.equal(await text("#update-said"), "Version 9.9.9 is on GitHub", "screen readers are not told");
  assert.equal(await page.locator("#update-line button:visible").count(), 2, "only What's new and Later");
  assert.ok(!(await visible("#update-install")) && !(await visible("#settings-update-install")),
    "a developer copy offered to replace itself");
  // The line stands in the Alert slot at the top of the map (not in the top bar any more), with its long
  // words; the start card, which it outranks, waits behind it.
  const placed = await measureLine(page);
  assert.equal(placed.holder, "slot-alert");
  assert.equal(placed.shows, "update-line");
  assert.ok(placed.shown && placed.inMap, `the line is not over the map, under the top bar: ${JSON.stringify(placed)}`);
  assert.ok(!placed.stripScrolls && !placed.barChanged, "the line still takes room in the top bar");
  assert.ok(!(await visible("#start-hint")), "the start card shows together with the line");
  await shot(page, FOLDER, "about-and-line");
  // The narrowest window the app allows (1000 px): the slot still has its 468 px (at the unit), so the long words show.
  const narrow = await openPage(browser, port, { width: 1000, height: 700 }, prepare);
  try {
    await narrow.page.waitForSelector("#update-line", { state: "visible" });
    await sleep(300);
    const fits = await measureLine(narrow.page);
    assert.ok(fits.shown && fits.inMap, `at 1000 px: ${JSON.stringify(fits)}`);
    assert.ok(Math.abs(fits.width - 468 * fits.scale) <= 1 && !fits.narrow, `at 1000 px the line is ${fits.width} px wide`);
    assert.ok(fits.wordsShown && !fits.wordsCut && fits.buttonsInside, `at 1000 px: ${JSON.stringify(fits)}`);
    assert.deepEqual(fits.buttonWords, ["What's new", "Later"]);
    assert.ok(!fits.stripScrolls && fits.clockInside && !fits.barChanged, "at 1000 px the line changed the top bar");
    assert.equal(fits.said, "Version 9.9.9 is on GitHub");
    await shot(narrow.page, FOLDER, "line-1000px", narrow.page.locator("#slot-alert"));
    // (The narrow slot, under 400 px, where the short words show, cannot be reached in a real window in stage
    // R1: the smallest map is about 545 px wide. Its rule is checked by slotlogic.test.ts.)
  } finally {
    await narrow.context.close();
  }
  // A second press within the minute: the engine's own sentence.
  await page.click("#settings-update-check");
  await until(async () => /^Checked a moment ago\. Try again in \d+ s\.$/.test(await text("#settings-update-result")),
    async () => `no wait was said: ${await text("#settings-update-result")}`);
  await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  await shot(page, FOLDER, "line", page.locator("#slot-alert"));
});

test("b2: with Ships, Planes and Weather on, the line shows at every width with its long words and takes nothing from the top bar", async () => {
  // The readouts then say real numbers and words, not dashes: measured at the widths people use.
  const wide = await openPage(browser, port, { width: 1920, height: 1000 }, prepare);
  try {
    const p = wide.page;
    await p.waitForSelector("#update-line", { state: "visible" });
    for (const layer of ["ships", "planes", "weather"]) await p.click(`#toolbar-left .tool[data-layer="${layer}"]`);
    await p.waitForFunction(() => window.__maats.fleet.size().ships > 2900 && window.__maats.fleet.size().planes > 1000,
      null, { timeout: 20000 });
    await p.waitForFunction(() => /\d/.test(document.getElementById("weather-temp").textContent ?? ""), null, { timeout: 20000 });
    for (const [width, height] of [[1920, 1000], [1600, 900], [1366, 768], [1280, 720], [1100, 700], [1000, 700]]) {
      await p.setViewportSize({ width, height });
      await sleep(600);
      const seen = await measureLine(p);
      // The line is over the map now: it shows at every width (it no longer waits for room in the top bar),
      // 468 px wide at the unit, with its long words.
      assert.ok(seen.shown && seen.inMap, `at ${width} px the line does not show over the map: ${JSON.stringify(seen)}`);
      assert.ok(Math.abs(seen.width - 468 * seen.scale) <= 1 && !seen.narrow, `at ${width} px the line is ${seen.width} px wide`);
      assert.ok(!seen.stripScrolls, `at ${width} px the top strip overflows: ${JSON.stringify(seen)}`);
      assert.ok(seen.clockInside, `at ${width} px the clock stands outside the strip`);
      assert.ok(!seen.barChanged, `at ${width} px the line took room from the name, the counters, the weather or the clock`);
      assert.ok(seen.wordsShown && !seen.wordsCut && seen.buttonsInside, `at ${width} px: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen.buttonWords, ["What's new", "Later"], `at ${width} px`);
      assert.equal(seen.said, "Version 9.9.9 is on GitHub");
      await shot(p, FOLDER, `line-layers-on-${width}px`, p.locator("#slot-alert"));
    }
  } finally {
    // The layers go off again (they are settings of the engine the other tests share).
    for (const layer of ["ships", "planes", "weather"]) {
      await wide.page.click(`#toolbar-left .tool[data-layer="${layer}"][aria-pressed="true"]`, { timeout: 5000 }).catch(() => {});
    }
    await wide.context.close();
  }
});

test("c: What's new shows what 9.9.9 brings, its page on GitHub one click away; Later hides the line, also after a reload", async () => {
  await page.click("#update-whatsnew");
  // The release's notes (the made-up ones of --source fake), as plain text in the window.
  await page.waitForSelector("#whats-new", { state: "visible" });
  const shown = await page.evaluate(() => window.__maats.whatsNew());
  assert.equal(shown?.mode, "coming");
  assert.deepEqual(shown?.lines, ["A made-up version, for the tests."]);
  assert.equal(await text("#whats-new-lead"), "Version 9.9.9 brings:");
  assert.ok(!(await visible("#whats-new-install")), "a developer copy offered to replace itself");
  await shot(page, FOLDER, "whats-new-coming", page.locator("#whats-new"));
  await page.click("#whats-new-page");
  await until(async () => opened.some((one) => one.body.link === "release" && one.page === "1"),
    "the page did not ask the engine to open the release's page");
  assert.deepEqual(opened.find((one) => one.body.link === "release").body, { link: "release" });
  await page.click("#whats-new-done");
  await page.waitForSelector("#whats-new", { state: "hidden" });
  assert.ok(await visible("#update-line"), "closing What's new closed the offer");
  // A Later the engine could not take (answered by the test): the line comes back.
  await page.route((url) => url.pathname === "/api/update/dismiss", (route) => route.fulfill({
    status: 500, contentType: "application/json", body: JSON.stringify({ error: "made-up failure" }) }), { times: 1 });
  await page.click("#update-later");
  await page.waitForSelector("#update-line", { state: "visible" });
  assert.equal((await update()).dismissed, null);
  // Esc while the keyboard is in the line is Later too (DESIGN.md 10.4); the keyboard goes to the map.
  await page.focus("#update-later");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#update-line", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")), true,
    "the keyboard did not go to the map");
  await until(async () => (await update()).dismissed === "9.9.9", "the engine was not told Later");
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await sleep(800);
  assert.ok(!(await visible("#update-line")), "the line came back after Later");
  // About still offers What's new.
  await openAbout();
  assert.ok(await visible("#settings-update-whatsnew"));
});

test("d: the switch turns the daily question off, and About says checking is off", async () => {
  await openAbout();
  await page.click("#settings-check-updates");
  await until(async () => (await page.getAttribute("#settings-check-updates", "aria-checked")) === "false",
    "the switch did not go off");
  await until(async () => (await text("#settings-update-result")) === "Checking is off.",
    async () => `About said: ${await text("#settings-update-result")}`);
  const state = await page.evaluate(async () => (await (await fetch("/api/state")).json()));
  assert.equal(state.settings.check_updates, false);
  await shot(page, FOLDER, "off", page.locator("#settings-panel"));
  await page.click("#settings-check-updates");
  await until(async () => (await page.getAttribute("#settings-check-updates", "aria-checked")) === "true",
    "the switch did not go on again");
});

test("f: playing an installed copy: Update shows, the made-up update runs with its bar, and the notes close", async () => {
  const play = (body) => page.evaluate(async (sent) => (await fetch("/api/test/update", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent) })).status, body);
  assert.equal(await play({ installed: true }), 200);
  try {
    await openAbout();
    await page.waitForSelector("#settings-update-install", { state: "visible" });
    assert.equal(await text("#settings-copy"), "Installed from the release zip.");
    assert.equal(await text("#settings-update-result"), "Version 9.9.9 is available (15.4 MB). Update downloads it "
      + "and restarts the app on it: your maps, settings and keys stay.");
    await page.click("#settings-update-install");
    // The line is the progress now (even after Later: the update is running), with its bar.
    await page.waitForSelector("#update-bar", { state: "visible", timeout: 5000 });
    assert.equal(await page.getAttribute("#update-line", "data-kind"), "job");
    assert.ok(!(await visible("#settings-update-install")), "Update stayed while the update runs");
    await shot(page, FOLDER, "update-running", page.locator("#slot-alert"));
    await until(async () => (await text("#update-words")) === "Test data: nothing was installed.",
      async () => `the made-up update never ended: ${await text("#update-words")}`, 15000);
    assert.equal(await text("#settings-update-result"), "Test data: nothing was installed.");
    assert.ok(await visible("#update-close"));
    // Settings lies over everything, the top strip dimmed under it: closed first, so that the note's cross is in reach.
    await page.click("#settings-close");
    await page.waitForSelector("#settings-panel", { state: "hidden" });
    await page.click("#update-close");
    // Later was said to 9.9.9 (test c): with the note closed, the line goes.
    await page.waitForSelector("#update-line", { state: "hidden" });
    // The note of an update that did not start, as the old version shows it after a roll back.
    assert.equal(await play({ installed: true, note: "start" }), 200);
    await page.waitForSelector("#update-line", { state: "visible" });
    assert.equal(await text("#update-words"), "The update to 9.9.9 did not start; you are still on "
      + `${(await update()).current}. Nothing of yours was changed.`);
    assert.ok(await visible("#update-close"));
    await shot(page, FOLDER, "not-updated", page.locator("#slot-alert"));
    // In the narrowest window (1000 px) the note says the whole sentence, on three lines of the slot's 468 px.
    // Its short words are ready for a narrow slot (not reachable in a real window in stage R1).
    const narrow = await openPage(browser, port, { width: 1000, height: 700 }, prepare);
    try {
      await narrow.page.waitForSelector("#update-line", { state: "visible" });
      // (A new window, unlike a reload, has not closed the made-up job's note yet: closed here first.)
      if ((await narrow.page.getAttribute("#update-line", "data-kind")) === "stopped") {
        await narrow.page.click("#update-close");
        await narrow.page.waitForFunction(() => document.getElementById("update-line").dataset.kind === "not-updated");
      }
      await sleep(400);
      const seen = await measureLine(narrow.page);
      assert.ok(seen.shown && seen.inMap && !seen.narrow, `at 1000 px: ${JSON.stringify(seen)}`);
      assert.ok(seen.wordsShown && !seen.wordsCut && seen.buttonsInside, `at 1000 px the note's words are cut: ${JSON.stringify(seen)}`);
      assert.ok(seen.height <= 62 * seen.scale, `the note with its three lines of words is ${seen.height} px high`);
      assert.ok(!seen.stripScrolls && seen.clockInside && !seen.barChanged, `at 1000 px the note changed the top bar: ${JSON.stringify(seen)}`);
      await shot(narrow.page, FOLDER, "not-updated-1000px", narrow.page.locator("#slot-alert"));
      assert.ok(!seen.briefShown, "the short words show in a slot of full width");
      assert.equal(await narrow.page.textContent("#update-brief"), "9.9.9 did not start");
    } finally {
      await narrow.context.close();
    }
    await page.click("#update-close");
    await page.waitForSelector("#update-line", { state: "hidden" });
    assert.equal(await play({ installed: true, note: "updated" }), 200);
    await until(async () => (await text("#update-words")) === `Updated to ${(await update()).current}`,
      "the new version did not say it was updated");
    // A note closed with the cross stays closed after a reload of the window.
    await page.click("#update-close");
    await page.waitForSelector("#update-line", { state: "hidden" });
    await page.reload();
    await page.evaluate(() => window.__maats.ready);
    await sleep(800);
    assert.ok(!(await visible("#update-line")), "a closed note came back after a reload");
  } finally {
    await play({ installed: false });
  }
  await page.waitForSelector("#settings-update-install", { state: "hidden" });
});

test("e: nothing left this PC and the page reported no error", async () => {
  assert.deepEqual(external, []);
  // (429: the second Check now within the minute; 500: the made-up failure of Later in c.)
  const unexpected = errors.filter((error) => !/429/.test(error)
    && !/^500 for .*\/api\/update\/dismiss$|status of 500/.test(error));
  assert.deepEqual(unexpected, []);
});
