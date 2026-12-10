// What's new in the window (docs/ARCHITECTURE.md, "What's new"): the real page
// in headless Edge against the real engine with --source fake, started with
// --whats-new (as an installed copy would be, so that it may open by itself),
// each in a scratch data folder of its own (a copy of the test map pack),
// deleted at the end.
//
// - A first start shows nothing (the tour's turn).
// - After an update (here: whats_new_seen set to an older version in
//   settings.json) it opens by itself once, without taking the keyboard, lists
//   every version since (the newest 8; the rest are counted as more), and saves
//   this version as seen.
// - Settings, About, "What's new": every version; the update line's "What's
//   new": since the update, or what an offered version brings (its notes from
//   the release, plain text only).
// - Esc, the cross, Close and a click on the map close it; the keyboard goes
//   back where it came from. It fits at 1000x560; with less motion, nothing moves.
// - The first-open tour comes first.
//
// Nothing leaves this PC: POST /api/open is answered by the test.
//
//   cd window && node --test --test-concurrency=1 ../tests/window/whatsnew.test.mjs
//
// Screenshots go to tests/artifacts/whatsnew/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, openPage, shot, sleep, slidesSettled, startEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "whatsnew";
const VIEWPORT = { width: 1366, height: 768 };
const SEEN_BEFORE = "0.3.18";

let browser, port, home, engine, page, external, errors, current;
/** Every other engine and folder of the tests, stopped and deleted at the end. */
const others = [];
/** Every POST /api/open the page sent, as its body. */
const opened = [];

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => {
    opened.push(JSON.parse(route.request().postData() ?? "null"));
    return route.fulfill({ status: 204 });
  });
  // Anything the page's security policy refuses is noted here.
  await p.addInitScript(() => {
    window.__violations = [];
    document.addEventListener("securitypolicyviolation",
      (event) => window.__violations.push(`${event.violatedDirective} ${event.blockedURI}`));
  });
}

/** A scratch data folder with the test map pack, and these settings (none: no settings.json). */
function folder(settings) {
  const made = mkdtempSync(join(tmpdir(), "maats-whatsnew-"));
  cpSync(join(TEST_HOME, "packs"), join(made, "packs"), { recursive: true });
  if (settings) writeFileSync(join(made, "settings.json"), JSON.stringify(settings), "utf-8");
  return made;
}

function startWhatsNewEngine(atPort, at, extra = []) {
  return startEngine(["--no-window", "--source", "fake", "--port", String(atPort), "--token", "test", "--seed", "1",
    "--whats-new", ...extra], { home: at, ready: "MAATS engine running" });
}

/** Another engine on its own folder, stopped with the rest at the end. */
async function another(settings, extra = []) {
  const at = folder(settings);
  const atPort = await freePort();
  const child = await startWhatsNewEngine(atPort, at, extra);
  others.push({ child, at });
  return atPort;
}

const text = async (selector, on = page) => ((await on.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const shown = (on = page) => on.evaluate(() => window.__maats.whatsNew());
const focusId = (on = page) => on.evaluate(() => (document.activeElement === document.body ? "body" : document.activeElement?.id ?? null));
const settingsOf = async (on = page) => (await on.evaluate(async () => (await fetch("/api/state")).json())).settings;
const play = (body, on = page) => on.evaluate(async (sent) => (await fetch("/api/test/update", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(sent) })).status, body);

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** At most this many versions are listed since an update; the rest are counted as more. */
const MOST_VERSIONS = 8;

/** The versions from `from` (left out) up to this one, newest first: all of them, not cut to MOST_VERSIONS. */
function allSince(from) {
  const [major, minor, patch] = current.split(".").map(Number);
  const low = Number(from.split(".")[2]);
  return Array.from({ length: patch - low }, (_, i) => `${major}.${minor}.${patch - i}`);
}

/** The versions listed since `from`: the newest MOST_VERSIONS of them. */
const versionsSince = (from) => allSince(from).slice(0, MOST_VERSIONS);

/** How many versions since `from` are left out of the list. */
const moreSince = (from) => Math.max(0, allSince(from).length - MOST_VERSIONS);

async function openAbout(on = page) {
  if (!(await on.isVisible("#settings-panel"))) await on.click("#settings-open");
  await on.click("#settings-tab-about");
  await on.waitForSelector("#settings-about", { state: "visible" });
}

async function waitOpen(on = page) {
  await on.waitForSelector("#whats-new", { state: "visible" });
  await slidesSettled(on);
}

async function waitClosed(on = page) {
  await on.waitForSelector("#whats-new", { state: "hidden" });
  await slidesSettled(on);
}

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  browser = await launchBrowser();
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
  for (const one of others) {
    await stopEngine(one.child);
    rmSync(one.at, { recursive: true, force: true });
  }
});

test("a: a first start shows nothing (the tour's turn), and saves nothing", async () => {
  const atPort = await another(null);
  const fresh = await openPage(browser, atPort, VIEWPORT, prepare);
  try {
    await sleep(1500);
    assert.ok(!(await fresh.page.isVisible("#whats-new")), "What's new opened on a first start");
    assert.equal(await fresh.page.evaluate(() => window.__maats.whatsNew()), null);
    assert.equal((await settingsOf(fresh.page)).whats_new_seen, undefined);
    assert.deepEqual(fresh.external, []);
    assert.deepEqual(fresh.errors, []);
  } finally {
    await fresh.context.close();
  }
});

test("b: after an update it opens by itself once, lists every version since, keeps the keyboard where it was", async () => {
  home = folder({ whats_new_seen: SEEN_BEFORE });
  port = await freePort();
  engine = await startWhatsNewEngine(port, home);
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  current = (await page.evaluate(async () => (await fetch("/api/state")).json())).version;
  await waitOpen();
  const seen = await shown();
  assert.equal(seen?.mode, "since");
  assert.deepEqual(seen?.versions, versionsSince(SEEN_BEFORE));
  assert.equal(seen?.more, moreSince(SEEN_BEFORE));
  assert.equal(await text("#whats-new-lead"), `Updated to ${current}. Here is what changed.`);
  assert.equal(await page.locator("#whats-new-body h3").first().textContent().then((words) => words.split(" · ")[0]), current);
  assert.equal(await focusId(), "body", "it took the keyboard");
  assert.equal(await text("#whats-new-said"), `What's new in ${current} is open. Escape closes it.`);
  assert.ok(!(await page.isVisible("#whats-new-install")) && !(await page.isVisible("#whats-new-page")));
  await until(async () => (await settingsOf()).whats_new_seen === current, "this version was not saved as seen");
  await shot(page, FOLDER, "b-by-itself", page.locator("#whats-new"));
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await sleep(1500);
  assert.ok(!(await page.isVisible("#whats-new")), "it opened again after a reload");
});

test("c: Esc, the cross, Close and a click on the map each close it", async () => {
  /** A point of the map beside the panel (it stands in the middle). */
  const besidePanel = () => page.evaluate(() => {
    const box = document.getElementById("map").getBoundingClientRect();
    const panel = document.getElementById("whats-new").getBoundingClientRect();
    return { x: (Math.max(box.left, 60) + panel.left) / 2, y: box.top + box.height / 2 };
  });
  let map = { x: 0, y: 0 };
  for (const how of ["Escape", "#whats-new-close", "#whats-new-done", "map"]) {
    await openAbout();
    await page.click("#settings-whats-new");
    await waitOpen();
    if (how === "Escape") await page.keyboard.press("Escape");
    else if (how === "map") {
      map = await besidePanel();
      await page.mouse.click(map.x, map.y);
    }
    else await page.click(how);
    await page.waitForSelector("#whats-new", { state: "hidden", timeout: 3000 }).catch(async () => {
      const at = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 200), map);
      assert.fail(`${how} did not close it (at the map's point: ${at})`);
    });
    await waitClosed();
    assert.equal(await shown(), null, how);
  }
});

test("d: Settings, About, What's new: every version; by the keyboard, the keyboard goes in and back to Settings' button", async () => {
  await page.locator("body").focus();
  await page.keyboard.press(",");
  await page.click("#settings-tab-about");
  await page.focus("#settings-whats-new");
  await page.keyboard.press("Enter");
  await waitOpen();
  const all = await shown();
  assert.equal(all?.mode, "all");
  assert.equal(all?.versions[0], current);
  assert.equal(all?.versions.at(-1), "0.3.0");
  assert.equal(await text("#whats-new-lead"), "Changes in each version, newest first.");
  assert.ok(!(await page.isVisible("#settings-panel")), "Settings stayed open under it");
  assert.equal(await focusId(), "whats-new-body");
  await page.keyboard.press("Escape");
  await waitClosed();
  assert.equal(await focusId(), "settings-open", "the keyboard was not given back");
  // With the mouse: nothing of it keeps the keyboard.
  await openAbout();
  await page.click("#settings-whats-new");
  await waitOpen();
  await page.click("#whats-new-close");
  await waitClosed();
  assert.equal(await focusId(), "body");
});

test("e: after an update, the line's What's new lists what changed, and closing it closes the line's note", async () => {
  assert.equal(await play({ installed: true, note: "updated" }), 200);
  try {
    await until(async () => (await text("#update-words")) === `Updated to ${current}`, "the line did not say updated");
    await page.click("#update-whatsnew");
    await waitOpen();
    const seen = await shown();
    assert.equal(seen?.mode, "since");
    // Since the version seen when this run started (the start's value), as when it opened by itself.
    assert.deepEqual(seen?.versions, versionsSince(SEEN_BEFORE));
    assert.equal(seen?.more, moreSince(SEEN_BEFORE));
    await page.click("#whats-new-done");
    await waitClosed();
    await page.waitForSelector("#update-line", { state: "hidden" });
  } finally {
    await play({ installed: false });
  }
});

test("f: an offered version: What's new shows what it brings; Update is there only in an installed copy", async () => {
  await openAbout();
  await page.click("#settings-update-check");
  await page.waitForSelector("#settings-update-whatsnew", { state: "visible" });
  await page.click("#settings-update-whatsnew");
  await waitOpen();
  assert.deepEqual(await shown(), {
    mode: "coming", version: "9.9.9", versions: ["9.9.9"], lines: ["A made-up version, for the tests."], more: 0, problem: null,
  });
  assert.equal(await text("#whats-new-lead"), "Version 9.9.9 brings:");
  assert.match(await text("#whats-new-body"), /These notes come from the release on GitHub\.$/);
  assert.ok(await page.isVisible("#whats-new-page"));
  assert.ok(!(await page.isVisible("#whats-new-install")), "a developer copy offered to replace itself");
  await page.click("#whats-new-page");
  await until(async () => opened.some((body) => body?.link === "release"), "the release's page was not asked for");
  // (the answer comes after the request is seen: wait for the words, do not read them at once)
  await until(async () => (await text("#whats-new-note")) === "Opened in your browser.",
    "the panel did not say the page was opened");
  await page.click("#whats-new-done");
  await waitClosed();
  // Playing an installed copy: Update is offered in it too.
  assert.equal(await play({ installed: true }), 200);
  try {
    await page.waitForSelector("#update-install", { state: "visible" });
    await page.click("#update-whatsnew");
    await waitOpen();
    assert.ok(await page.isVisible("#whats-new-install"));
    await shot(page, FOLDER, "f-coming-installed", page.locator("#whats-new"));
    await page.click("#whats-new-close");
    await waitClosed();
  } finally {
    await play({ installed: false });
  }
});

test("g: a release's notes are shown as text: nothing in them is markup, and a release with none opens its page", async () => {
  const hostile = ["<b>Bold</b> <img src=x onerror=\"window.__hit=1\"> & more", "Right‮to left", "a".repeat(400)];
  assert.equal(await play({ installed: false, notes: hostile }), 200);
  await page.waitForSelector("#update-line", { state: "visible" });
  await page.click("#update-whatsnew");
  await waitOpen();
  const seen = await shown();
  assert.equal(seen?.lines[0], "<b>Bold</b> <img src=x onerror=\"window.__hit=1\"> & more");
  assert.equal(seen?.lines[1], "Rightto left", "a direction mark was kept");
  assert.ok(seen?.lines[2].length <= 200 && seen?.lines[2].endsWith("…"), "a long line was not cut short");
  assert.equal(await page.locator("#whats-new b, #whats-new img").count(), 0);
  assert.match(await text("#whats-new-body"), /<b>Bold<\/b> <img src=x/);
  assert.equal(await page.evaluate(() => window.__hit ?? null), null);
  assert.deepEqual(await page.evaluate(() => window.__violations), []);
  await shot(page, FOLDER, "g-hostile", page.locator("#whats-new"));
  await page.keyboard.press("Escape");
  await waitClosed();
  // A release whose text has no notes: What's new opens its page, as before.
  const asked = opened.length;
  assert.equal(await play({ installed: false, notes: [] }), 200);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("update")?.latest?.notes)) === null,
    "the notes did not go");
  await page.click("#update-whatsnew");
  await until(async () => opened.length > asked, "the release's page was not asked for");
  await sleep(300);
  assert.ok(!(await page.isVisible("#whats-new")));
  assert.equal(await play({ installed: false, notes: ["A made-up version, for the tests."] }), 200);
});

test("h: it fits from 1000x560 up; every version's notes scroll inside it", async () => {
  for (const viewport of [{ width: 1000, height: 560 }, { width: 1000, height: 650 }, { width: 1920, height: 1080 }]) {
    const one = await openPage(browser, port, viewport, prepare);
    try {
      await openAbout(one.page);
      await one.page.click("#settings-whats-new");
      await waitOpen(one.page);
      const fit = await one.page.evaluate(() => {
        const box = (id) => document.getElementById(id).getBoundingClientRect();
        const panel = box("whats-new");
        const body = document.getElementById("whats-new-body");
        const done = box("whats-new-done");
        return {
          inside: panel.left >= 0 && panel.top >= 0 && panel.right <= innerWidth && panel.bottom <= innerHeight,
          doneInside: done.bottom <= panel.bottom && done.top >= panel.top && done.width > 0,
          scrolls: body.scrollHeight > body.clientHeight, bodyHeight: body.clientHeight,
          overflowX: body.scrollWidth > body.clientWidth + 1,
        };
      });
      const where = `${viewport.width}x${viewport.height}`;
      assert.ok(fit.inside, `${where}: the panel stands outside the window`);
      assert.ok(fit.doneInside, `${where}: Close is cut off`);
      assert.ok(fit.scrolls, `${where}: every version fitted without scrolling: the list was cut?`);
      assert.ok(fit.bodyHeight >= 64, `${where}: the list is too low to read`);
      assert.ok(!fit.overflowX, `${where}: the list is wider than the panel`);
      await shot(one.page, FOLDER, `h-${where}`);
      assert.deepEqual(one.errors, []);
    } finally {
      await one.context.close();
    }
  }
});

test("i: with less motion asked for, it opens and closes at once, with no movement", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await openAbout();
    await page.click("#settings-whats-new");
    await page.waitForSelector("#whats-new", { state: "visible" });
    assert.equal(await page.getAttribute("#whats-new", "data-slide"), "open");
    assert.equal(await page.evaluate(() => document.getElementById("whats-new").getAnimations().length), 0);
    await page.click("#whats-new-done");
    assert.equal(await page.getAttribute("#whats-new", "data-slide"), "closed");
    assert.ok(await page.isHidden("#whats-new"));
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
});

test("j: the first-open tour comes first: What's new waits, and nothing is saved", async () => {
  const atPort = await another({ whats_new_seen: SEEN_BEFORE, tour_seen: false }, ["--tour"]);
  const both = await openPage(browser, atPort, VIEWPORT, prepare);
  try {
    await both.page.waitForSelector("#tour", { state: "visible" });
    await sleep(1500);
    assert.ok(!(await both.page.isVisible("#whats-new")), "What's new opened with the tour");
    assert.equal((await settingsOf(both.page)).whats_new_seen, SEEN_BEFORE);
    assert.deepEqual(both.external, []);
  } finally {
    await both.context.close();
  }
});

test("k: nothing left this PC and the page reported no error", async () => {
  assert.deepEqual(external, []);
  // (429: a second Check now within the minute, should one have happened.)
  assert.deepEqual(errors.filter((error) => !/429/.test(error)), []);
  assert.deepEqual(await page.evaluate(() => window.__violations), []);
});
