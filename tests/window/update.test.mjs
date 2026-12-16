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
 * The top strip with the line as it stands: whether the line shows and in what form, whether the
 * strip overflows, and which other parts are narrower than without the line (the line may take
 * room only from the line of news; and, in its smallest form only, from the weather's words).
 */
function measureStrip(p) {
  return p.evaluate(() => {
    const strip = document.getElementById("strip-top");
    const line = document.getElementById("update-line");
    const width = (part) => part.getBoundingClientRect().width;
    const weather = document.getElementById("weather");
    const others = [...strip.children].flatMap((part) => (part === line || part.id === "news" ? []
      : part === weather ? [...weather.children] : [part]));
    const withLine = others.map(width);
    const shown = !line.hidden;
    const seen = {
      shown, form: line.dataset.form, scrolls: strip.scrollWidth > strip.clientWidth + 1,
      wordmark: width(strip.querySelector(".wordmark")),
      clockInside: strip.querySelector(".clock").getBoundingClientRect().right <= strip.getBoundingClientRect().right + 0.5,
      wordsShown: width(document.getElementById("update-words")) > 0,
      // The buttons' words stay for screen readers in every form (clipped in "icon", not removed).
      // (Only the buttons shown: Update and the note's cross are hidden in a developer copy.)
      buttonWords: [...line.querySelectorAll("button")].filter((button) => !button.hidden)
        .map((button) => [...button.querySelectorAll(".update-long, .update-short")]
        .filter((part) => getComputedStyle(part).display !== "none").map((part) => part.textContent).join("")),
      said: document.getElementById("update-said").textContent,
    };
    line.hidden = true;
    const without = others.map(width);
    line.hidden = !shown;
    seen.squeezed = others.filter((_, at) => withLine[at] < without[at] - 0.5).map((part) => part.id || part.className)
      .filter((id) => !(id === "weather-text" && (seen.form === "icon" || seen.form === "bare")));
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

test("b: Check now finds the made-up 9.9.9: About and the top strip say so, with no Update button", async () => {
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
  // The line stands in the top strip, inside it, and leaves the clock where it was.
  const placed = await page.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect();
    const strip = box("strip-top");
    const line = box("update-line");
    return { inside: line.top >= strip.top - 0.5 && line.bottom <= strip.bottom + 0.5 && line.right <= strip.right,
      stripScrolls: document.getElementById("strip-top").scrollWidth > document.getElementById("strip-top").clientWidth + 1 };
  });
  assert.ok(placed.inside, "the line is not inside the top strip");
  assert.ok(!placed.stripScrolls, "the top strip overflows");
  await shot(page, FOLDER, "about-and-line");
  // The narrowest window the app allows (1000 px): the line, the clock and the readouts still fit.
  const narrow = await openPage(browser, port, { width: 1000, height: 700 }, prepare);
  try {
    await narrow.page.waitForSelector("#update-line", { state: "visible" });
    await sleep(300);
    const fits = await measureStrip(narrow.page);
    assert.ok(!fits.scrolls, "at 1000 px the top strip overflows with the line on");
    assert.ok(fits.clockInside, "at 1000 px the clock stands outside the strip");
    assert.deepEqual(fits.squeezed, [], "at 1000 px the line took room from the name, the counters or the clock");
    assert.ok(fits.wordmark > 60, "the app's name gave its room to the line");
    assert.equal(fits.said, "Version 9.9.9 is on GitHub");
    await shot(narrow.page, FOLDER, "line-1000px", narrow.page.locator("#strip-top"));
  } finally {
    await narrow.context.close();
  }
  // A second press within the minute: the engine's own sentence.
  await page.click("#settings-update-check");
  await until(async () => /^Checked a moment ago\. Try again in \d+ s\.$/.test(await text("#settings-update-result")),
    async () => `no wait was said: ${await text("#settings-update-result")}`);
  await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  await shot(page, FOLDER, "line", page.locator("#strip-top"));
});

test("b2: with Ships, Planes and Weather on, the line takes only the room left, in the widest form that fits", async () => {
  // The readouts then say real numbers and words, not dashes: measured at the widths people use.
  const wide = await openPage(browser, port, { width: 1920, height: 1000 }, prepare);
  const forms = {};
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
      const seen = await measureStrip(p);
      // At 1000 px (the narrowest window) with all three on, the strip may have no room left at all:
      // the line then waits for room, and About still says it.
      forms[width] = seen.shown ? seen.form : "waits";
      assert.ok(seen.shown || width <= 1000, `at ${width} px the line found no room: ${JSON.stringify(seen)}`);
      assert.ok(!seen.scrolls, `at ${width} px the top strip overflows: ${JSON.stringify(seen)}`);
      assert.ok(seen.clockInside, `at ${width} px the clock stands outside the strip`);
      assert.deepEqual(seen.squeezed, [], `at ${width} px the line took room from the name, the counters, the weather or the clock`);
      assert.ok(seen.wordmark > 60, `at ${width} px the app's name gave its room to the line`);
      assert.equal(seen.wordsShown, seen.shown && seen.form === "full", `at ${width} px: words shown in the form ${seen.form}`);
      assert.deepEqual(seen.buttonWords, [seen.form === "short" ? "9.9.9 is out" : "What's new", "Later"], `at ${width} px`);
      assert.equal(seen.said, "Version 9.9.9 is on GitHub");
      await shot(p, FOLDER, `strip-layers-on-${width}px`, p.locator("#strip-top"));
    }
    assert.notEqual(forms[1920], "icon", "at 1920 px there is room for words");
  } finally {
    // The layers go off again (they are settings of the engine the other tests share).
    for (const layer of ["ships", "planes", "weather"]) {
      await wide.page.click(`#toolbar-left .tool[data-layer="${layer}"][aria-pressed="true"]`, { timeout: 5000 }).catch(() => {});
    }
    await wide.context.close();
  }
  console.log(`the line's forms by width: ${JSON.stringify(forms)}`);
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
  await page.click("#update-later");
  await page.waitForSelector("#update-line", { state: "hidden" });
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
    await shot(page, FOLDER, "update-running", page.locator("#strip-top"));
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
    await shot(page, FOLDER, "not-updated", page.locator("#strip-top"));
    // In the narrowest window (1000 px) the note still says, in words, what happened and why.
    const narrow = await openPage(browser, port, { width: 1000, height: 700 }, prepare);
    try {
      await narrow.page.waitForSelector("#update-line", { state: "visible" });
      // (A new window, unlike a reload, has not closed the made-up job's note yet: closed here first.)
      if ((await narrow.page.getAttribute("#update-line", "data-kind")) === "stopped") {
        await narrow.page.click("#update-close");
        await narrow.page.waitForFunction(() => document.getElementById("update-line").dataset.kind === "not-updated");
      }
      await sleep(400);
      const seen = await measureStrip(narrow.page);
      assert.ok(seen.shown && ["short", "icon"].includes(seen.form), `at 1000 px: ${JSON.stringify(seen)}`);
      assert.ok(!seen.scrolls && seen.clockInside, `at 1000 px the top strip overflows: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen.squeezed.filter((id) => id !== "weather-text"), []);
      const brief = await narrow.page.evaluate(() => {
        const node = document.getElementById("update-brief");
        return { text: node.textContent, width: node.getBoundingClientRect().width };
      });
      assert.equal(brief.text, "9.9.9 did not start");
      assert.ok(brief.width > 40, "at 1000 px the note's words are not shown");
      await shot(narrow.page, FOLDER, "not-updated-1000px", narrow.page.locator("#strip-top"));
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
