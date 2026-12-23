// The first-open tour (docs/ARCHITECTURE.md, "The first-open tour"): the real
// page in headless Edge against the real engine with --source fake and the
// flag --tour (without it the tour never opens by itself with the made-up
// world), in a scratch data folder of its own with a COPY of the test pack's
// fonts, symbols and small street map (world-z5). A second engine with an
// empty data folder is the fresh install without a map. Both folders are
// deleted at the end; nothing is written to tests/data.
//
// Answered inside the test, and only that: POST /api/open, so that no browser
// tab opens on this PC; the body the page sent is checked there.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/tour/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startEngine, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "tour";
const BIG = { width: 1366, height: 768 };
const SMALL = { width: 1000, height: 560 };
const STEPS = ["welcome", "layers", "search", "tracking", "maps", "filters", "settings", "keys"];
const TITLES = ["Welcome to Planeteer - MAATS", "What to show", "Search", "Follow a ship or plane", "Maps", "Filters",
  "Settings", "Free keys for more"];
const NO_MAP = "No map is installed yet, so the map is blank. Download one in the Map library: it is used at once, no restart.";

let port, home, bare, engine, browser, page, context, external, errors;
/** Every POST /api/open the page sent, as its body. */
const opened = [];

function startTourEngine(atPort, folder) {
  return startEngine(["--no-window", "--source", "fake", "--port", String(atPort), "--token", "test", "--seed", "1",
    "--tour"], { home: folder, ready: "MAATS engine running" });
}

async function prepare(p) {
  // Staged: the engine would open a tab in the PC's browser. Only the body is noted.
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

// ---------------------------------------------------------------- helpers

const text = async (selector, on = page) => ((await on.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const tourShown = (on = page) => on.isVisible("#tour");
const stepOf = (on = page) => on.getAttribute("#tour", "data-step");
const focusId = (on = page) => on.evaluate(() => document.activeElement?.id ?? null);
const engineState = (on = page) => on.evaluate(async () => (await fetch("/api/state")).json());
const tourSeen = async (on = page) => (await engineState(on)).settings.tour_seen;

async function until(happened, complaint, ms = 10000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/**
 * Waits until the card and the ring stand still: the same place and size,
 * frame after frame, for STILL_FRAMES frames running. The ring slides for
 * 180 ms after every change, and the card is placed again whenever the
 * window, a panel or the card's own words change; a fixed pause was
 * sometimes too short on a busy PC. `also` names more boxes that must stand
 * still too (the search box while its list comes).
 */
const STILL_FRAMES = 6;
async function settled(on = page, also = []) {
  const still = await on.evaluate(({ frames, also }) => new Promise((resolve) => {
    const where = () => ["#tour", "#tour-ring", ...also].map((selector) => {
      const node = document.querySelector(selector);
      if (!node || !node.checkVisibility()) return "-";
      const r = node.getBoundingClientRect();
      return `${r.left},${r.top},${r.width},${r.height}`;
    }).join(" ");
    const end = performance.now() + 5000;
    let last = where();
    let same = 0;
    const look = () => {
      const now = where();
      same = now === last ? same + 1 : 0;
      last = now;
      if (same >= frames) resolve(true);
      else if (performance.now() > end) resolve(last);
      else requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }), { frames: STILL_FRAMES, also });
  assert.equal(still, true, `the tour's card and ring were still moving after 5 seconds: ${still}`);
}

/** Sets tour_seen in the engine as the page would (the test's way to start afresh). */
const setSeen = (value, on = page) => on.evaluate(async (value) => (await fetch("/api/settings", {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ tour_seen: value }),
})).status, value);

/**
 * Where the card, the ring and every visible target of the step on show stand,
 * as the page lays them out.
 */
const facts = (on = page) => on.evaluate(() => {
  const box = (node) => {
    const r = node.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };
  const TARGETS = {
    welcome: [], layers: ["#toolbar-left"], search: ["#search"], tracking: ["#map"],
    maps: ['#toolbar-right [aria-labelledby="style-label"]', "#maps-open", "#wxmaps-label",
      '#toolbar-right [aria-labelledby="wxmaps-label"]', "#no-map"],
    filters: ["#ship-filter-open", "#plane-filter-open"], settings: ["#settings-open"], keys: ["#settings-open"],
  };
  const card = document.getElementById("tour");
  const ring = document.getElementById("tour-ring");
  const step = card.dataset.step;
  const targets = (TARGETS[step] ?? []).flatMap((selector) => [...document.querySelectorAll(selector)])
    .filter((node) => node.checkVisibility() && node.getBoundingClientRect().width > 0)
    .map((node) => ({ id: node.id || node.getAttribute("aria-labelledby"), ...box(node) }));
  return {
    step, view: { width: innerWidth, height: innerHeight }, card: box(card), ring: ring.hidden ? null : box(ring),
    targets, scrolls: card.scrollHeight > card.clientHeight + 1,
    count: document.getElementById("tour-count").textContent, title: document.getElementById("tour-title").textContent,
    next: document.getElementById("tour-next").textContent, back: document.getElementById("tour-back").disabled,
  };
});

const touches = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5
  && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

/** The step on show is right: its words, the card inside the window, the ring round every target, the card off them. */
async function checkStep(index, size, on = page) {
  const seen = await facts(on);
  const where = `${STEPS[index]} at ${size.width} x ${size.height}: ${JSON.stringify(seen)}`;
  assert.equal(seen.step, STEPS[index], where);
  assert.equal(seen.count, `Step ${index + 1} of 8`);
  assert.equal(seen.title, TITLES[index]);
  assert.equal(seen.next, index === 7 ? "Done" : "Next");
  assert.equal(seen.back, index === 0);
  const { card, view } = seen;
  assert.ok(card.left >= 11.5 && card.top >= 11.5 && card.right <= view.width - 11.5 && card.bottom <= view.height - 11.5,
    `the card is not inside the window: ${where}`);
  assert.ok(!seen.scrolls, `the card's words do not fit in it: ${where}`);
  if (index === 0) {
    assert.equal(seen.ring, null, "the welcome has a ring");
    return seen;
  }
  assert.ok(seen.targets.length > 0, `no target of this step can be seen: ${where}`);
  assert.ok(seen.ring, `no ring: ${where}`);
  for (const target of seen.targets) {
    // The ring goes round every target (cut to the window).
    assert.ok(seen.ring.left <= Math.max(0, target.left) + 0.5 && seen.ring.top <= Math.max(0, target.top) + 0.5
      && seen.ring.right >= Math.min(view.width, target.right) - 0.5
      && seen.ring.bottom >= Math.min(view.height, target.bottom) - 0.5, `the ring misses ${target.id}: ${where}`);
    if (STEPS[index] === "tracking") {
      // The map is the thing described: the card stands inside it, at its top.
      assert.ok(card.left >= target.left && card.right <= target.right && card.top >= target.top, where);
    } else {
      assert.ok(!touches(card, target), `the card covers ${target.id}: ${where}`);
      assert.ok(!touches(card, seen.ring), `the card lies on the ring: ${where}`);
    }
  }
  return seen;
}

/** Walks the tour from step 1 to step 8 with Next, checking and photographing each step. */
async function walk(size, name, on = page) {
  for (let index = 0; index < STEPS.length; index++) {
    if (index > 0) await on.click("#tour-next");
    await until(async () => (await stepOf(on)) === STEPS[index], `step ${STEPS[index]} did not come`);
    await settled(on);
    await checkStep(index, size, on);
    await shot(on, FOLDER, `${name}-${index + 1}-${STEPS[index]}`);
  }
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: every file COPIED (never linked).
  home = mkdtempSync(join(tmpdir(), "maats-tour-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  bare = mkdtempSync(join(tmpdir(), "maats-tour-bare-"));
  port = await freePort();
  engine = await startTourEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors } = await openPage(browser, port, BIG, prepare));
  await mapSettled(page);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (const folder of [home, bare]) if (folder) rmSync(folder, { recursive: true, force: true });
});

test("a: on the first open the tour shows by itself at its first step, the keyboard on Next", async () => {
  await page.waitForSelector("#tour", { state: "visible", timeout: 5000 });
  assert.equal(await stepOf(), "welcome");
  assert.equal(await focusId(), "tour-next");
  assert.equal(await page.getAttribute("#tour", "role"), "dialog");
  assert.equal(await page.getAttribute("#tour", "aria-modal"), "false");
  assert.equal(await page.getAttribute("#tour", "aria-labelledby"), "tour-title");
  assert.equal(await page.getAttribute("#tour", "aria-describedby"), "tour-words");
  assert.equal(await page.getAttribute("#tour-ring", "aria-hidden"), "true");
  assert.equal(await text("#tour-skip"), "Skip tour");
  assert.match(await text("#tour-words"), /^A live map of ships and planes/);
  await checkStep(0, BIG);
  // Opening it saved nothing yet.
  assert.equal(await tourSeen(), false);
  // Not modal: the map can still be used underneath (a layer switch works with the tour open).
  await page.click('#toolbar-left [data-layer="ships"]');
  await until(async () => (await engineState()).layers.ships === true, "Ships could not be switched on under the tour");
  assert.ok(await tourShown(), "a click elsewhere closed the tour");
  await page.click('#toolbar-left [data-layer="ships"]');
  await until(async () => (await engineState()).layers.ships === false, "Ships stayed on");
  await page.focus("#tour-next");
});

test("b: every step points at a visible control and never covers it, at 1366 x 768 and 1000 x 560", async () => {
  await walk(BIG, "1366x768");
  // The same at the smallest window, walked back with Back first, then forward again.
  await page.setViewportSize(SMALL);
  await settled();
  for (let index = STEPS.length - 1; index >= 0; index--) {
    if (index < STEPS.length - 1) await page.click("#tour-back");
    await until(async () => (await stepOf()) === STEPS[index], `step ${STEPS[index]} did not come back`);
    await settled();
    await checkStep(index, SMALL);
  }
  await walk(SMALL, "1000x560");
  await page.setViewportSize(BIG);
  await settled();
  await checkStep(7, BIG);
});

test("c: the last step's buttons send only their ids; Open Your keys ends the tour at Settings, Your keys", async () => {
  assert.equal(await stepOf(), "keys");
  assert.equal(await text("#tour-openwaters"), "Get an Open Waters token");
  assert.equal(await text("#tour-windy"), "Get a Windy key");
  assert.equal(await text("#tour-keys"), "Open Your keys");
  const lines = (await page.innerText("#tour-extra")).replace(/\s+/g, " ");
  assert.match(lines, /Open Waters token: adds more ships at once\. No account needed: on the token page, copy the long token that starts with ak1\., then paste it in Settings, Your keys, and press Test and save\./);
  assert.match(lines, /Windy webcams key: adds Windy's cameras\. Make a free account at api\.windy\.com\/keys/);
  opened.length = 0;
  await settled();
  await page.click("#tour-openwaters");
  await until(async () => (await text("#tour-said")) === "Opened in your browser.", "no word after opening the page");
  // The card has grown by that line and is placed again.
  await settled();
  await page.click("#tour-windy");
  await until(async () => opened.length === 2, "the Windy button sent nothing");
  assert.deepEqual(opened, [{ link: "openwaters-token-page" }, { link: "windy-keys" }]);
  assert.ok(await tourShown(), "a link button closed the tour");
  assert.equal(await tourSeen(), false);
  await settled();
  await page.click("#tour-keys");
  await page.waitForSelector("#tour", { state: "hidden" });
  assert.ok(await page.isHidden("#tour-ring"));
  await until(async () => (await page.getAttribute("#settings-panel", "data-open")) === "true", "Settings did not open");
  assert.equal(await page.getAttribute("#settings-tabs [aria-selected=true]", "data-section"), "keys");
  await until(async () => (await tourSeen()) === true, "tour_seen was not saved");
  await shot(page, FOLDER, "c-your-keys");
  await page.click("#settings-close");
});

test("d: Skip tour ends it, it is saved as seen, and it does not come back after a reload", async () => {
  assert.equal(await setSeen(false), 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#tour", { state: "visible", timeout: 5000 });
  await settled();
  await page.click("#tour-next");
  await settled();
  await page.click("#tour-skip");
  await page.waitForSelector("#tour", { state: "hidden" });
  assert.ok(await page.isHidden("#tour-ring"));
  await until(async () => (await tourSeen()) === true, "tour_seen was not saved after Skip tour");
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await sleep(1500);
  assert.ok(!(await tourShown()), "the tour came back after it was skipped");
  await shot(page, FOLDER, "d-after-skip");
});

test("e: Esc skips it from anywhere, before anything else in the Esc chain", async () => {
  assert.equal(await setSeen(false), 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#tour", { state: "visible", timeout: 5000 });
  // The credits panel open under the tour: Esc closes the tour only.
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  await page.focus("#tour-next");
  await page.keyboard.press("ArrowRight");
  assert.equal(await stepOf(), "layers");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#tour", { state: "hidden" });
  assert.ok(await page.isVisible("#credits-panel"), "Esc closed the credits panel too");
  await until(async () => (await tourSeen()) === true, "tour_seen was not saved after Esc");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#credits-panel", { state: "hidden" });
  // Esc with the keyboard outside the card (on the map) skips it too.
  assert.equal(await setSeen(false), 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#tour", { state: "visible", timeout: 5000 });
  await page.mouse.click(683, 420);
  assert.ok(await tourShown(), "a click on the map closed the tour");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#tour", { state: "hidden" });
  await until(async () => (await tourSeen()) === true, "tour_seen was not saved after Esc from the map");
});

test("f: Show the tour again, in Settings, About, by mouse and by keyboard", async () => {
  await page.click("#settings-open");
  await page.click("#settings-tab-about");
  assert.equal(await text("#settings-tour"), "Show the tour again");
  await shot(page, FOLDER, "f-about");
  await page.click("#settings-tour");
  await page.waitForSelector("#tour", { state: "visible" });
  await slidesSettled(page);
  assert.ok(await page.isHidden("#settings-panel"), "Settings stayed open under the tour");
  assert.equal(await stepOf(), "welcome");
  assert.equal(await focusId(), "tour-next");
  await page.click("#tour-next");
  await page.click("#tour-back");
  assert.equal(await stepOf(), "welcome");
  // Back is disabled on the first step: the keyboard went to Next.
  assert.equal(await focusId(), "tour-next");
  await page.click("#tour-skip");
  await page.waitForSelector("#tour", { state: "hidden" });
  // By keyboard: Esc ends it, and the keyboard goes back to the gear.
  await page.focus("#settings-open");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.focus("#settings-tab-about");
  await page.keyboard.press("Enter");
  await page.focus("#settings-tour");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tour", { state: "visible" });
  assert.equal(await focusId(), "tour-next");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#tour", { state: "hidden" });
  assert.equal(await focusId(), "settings-open");
  await slidesSettled(page);
  assert.ok(await page.isHidden("#settings-panel"), "Esc reopened Settings");
  assert.equal(await tourSeen(), true);
});

test("g: the keyboard alone: Enter walks to Done, Tab reaches every button in order, arrows go back and forth", async () => {
  await page.click("#settings-open");
  await page.click("#settings-tab-about");
  await page.focus("#settings-tour");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tour", { state: "visible" });
  // Tab order on the first step: Next, then Skip tour (Back is disabled).
  await page.keyboard.press("Tab");
  assert.equal(await focusId(), "tour-skip");
  await page.keyboard.press("Shift+Tab");
  assert.equal(await focusId(), "tour-next");
  // The screen reader hears each new step.
  await page.keyboard.press("Enter");
  assert.equal(await stepOf(), "layers");
  assert.equal(await text("#tour-live"), "Step 2 of 8: What to show");
  assert.equal(await page.getAttribute("#tour-live", "aria-live"), "polite");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await stepOf(), "welcome");
  for (let index = 1; index < STEPS.length; index++) {
    await page.keyboard.press("Enter");
    assert.equal(await stepOf(), STEPS[index]);
    assert.equal(await focusId(), "tour-next");
  }
  // On the last step Tab goes through the key buttons, then Back, Done and Skip tour.
  await page.focus("#tour-openwaters");
  const order = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press("Tab");
    order.push(await focusId());
  }
  assert.deepEqual(order, ["tour-windy", "tour-keys", "tour-back", "tour-next", "tour-skip"]);
  await page.focus("#tour-next");
  await page.keyboard.press("Enter");
  await page.waitForSelector("#tour", { state: "hidden" });
  assert.equal(await focusId(), "settings-open");
});

test("h: the window closing or reloading while the tour is open counts as seen", async () => {
  assert.equal(await setSeen(false), 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#tour", { state: "visible", timeout: 5000 });
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await tourSeen()) === true, "tour_seen was not saved when the page went away");
  await sleep(1500);
  assert.ok(!(await tourShown()), "the tour came back after the page went away during it");
});

test("i: a fresh install without a map: the Maps step says so first and opens the Map library", async () => {
  // First without --tour: the made-up world never offers the tour (as for every other window test).
  const quietPort = await freePort();
  const quiet = await startTestEngine(quietPort, bare);
  try {
    const plain = await openPage(browser, quietPort, SMALL, prepare);
    try {
      await sleep(1500);
      assert.ok(!(await tourShown(plain.page)), "the tour opened with --source fake and no --tour");
      assert.equal((await engineState(plain.page)).tour_auto, false);
    } finally {
      await plain.context.close();
    }
  } finally {
    await stopEngine(quiet);
  }
  const barePort = await freePort();
  const bareEngine = await startTourEngine(barePort, bare);
  try {
    const fresh = await openPage(browser, barePort, SMALL, prepare);
    const small = fresh.page;
    try {
      await small.waitForSelector("#no-map", { state: "visible" });
      await small.waitForSelector("#tour", { state: "visible", timeout: 5000 });
      for (let index = 1; index <= 4; index++) {
        await settled(small);
        await small.click("#tour-next");
      }
      assert.equal(await stepOf(small), "maps");
      await settled(small);
      const seen = await checkStep(4, SMALL, small);
      assert.ok(seen.targets.some((target) => target.id === "no-map"), "the ring does not take in the no-map note");
      assert.equal(await small.textContent("#tour-words p:first-child"), NO_MAP);
      assert.equal(await text("#tour-maps", small), "Open the Map library");
      await shot(small, FOLDER, "i-no-map-1000x560");
      await small.setViewportSize(BIG);
      await settled(small);
      await checkStep(4, BIG, small);
      await shot(small, FOLDER, "i-no-map-1366x768");
      await small.click("#tour-maps");
      await small.waitForSelector("#tour", { state: "hidden" });
      await until(async () => (await small.getAttribute("#settings-panel", "data-open")) === "true",
        "the Map library did not open");
      assert.equal(await small.getAttribute("#settings-tabs [aria-selected=true]", "data-section"), "data");
      await until(async () => (await tourSeen(small)) === true, "tour_seen was not saved");
      await shot(small, FOLDER, "i-map-library");
      assert.deepEqual(fresh.external, []);
      assert.deepEqual(fresh.errors, []);
      assert.deepEqual(await small.evaluate(() => window.__violations), []);
    } finally {
      await fresh.context.close();
    }
  } finally {
    await stopEngine(bareEngine);
  }
});

/** The box of the first element of a selector, as the page lays it out (null: not seen). */
const boxOf = (selector, on = page) => on.evaluate((selector) => {
  const node = document.querySelector(selector);
  if (!node || !node.checkVisibility()) return null;
  const r = node.getBoundingClientRect();
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}, selector);

/** The card stands inside the window, off its ring and off the open panel (or box) `selector`. */
async function checkOff(selector, size, name) {
  // Placed again on the panel's change; the ring slides for 180 ms.
  await settled(page, [selector]);
  const seen = await facts();
  const panel = await boxOf(selector);
  const where = `${seen.step} with ${selector} open at ${size.width} x ${size.height}: ${JSON.stringify({ seen, panel })}`;
  assert.ok(panel, `${selector} is not open: ${where}`);
  const { card, view } = seen;
  assert.ok(card.left >= 11.5 && card.top >= 11.5 && card.right <= view.width - 11.5 && card.bottom <= view.height - 11.5,
    `the card is not inside the window: ${where}`);
  assert.ok(!touches(card, panel), `the card covers ${selector}: ${where}`);
  if (seen.ring && seen.step !== "tracking") assert.ok(!touches(card, seen.ring), `the card lies on the ring: ${where}`);
  await shot(page, FOLDER, `k-${size.width}x${size.height}-${name}`);
  return seen;
}

/**
 * Settings open (the window in the middle, over everything): the tour waits on its step, its card and ring out of
 * sight, and Esc is Settings' (the tour stays); Settings closed, the card is back on the same step.
 */
async function waitsForSettings(step, size, name) {
  await until(async () => (await page.getAttribute("#settings-panel", "data-open")) === "true", "Settings did not open");
  await until(async () => (await page.getAttribute("#tour", "data-paused")) === "true"
    && (await page.getAttribute("#tour-ring", "data-paused")) === "true", "the tour did not wait for Settings");
  const hidden = await page.evaluate(() => ["tour", "tour-ring"].map((id) => document.getElementById(id))
    .every((node) => node.hidden || !node.checkVisibility({ visibilityProperty: true })));
  assert.ok(hidden, `the tour stands over Settings at ${size.width} x ${size.height}`);
  assert.equal(await stepOf(), step, "the tour left its step");
  await shot(page, FOLDER, `k-${size.width}x${size.height}-${name}`);
  // Esc closes Settings, not the tour.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  await until(async () => (await page.getAttribute("#tour", "data-paused")) === "false", "the tour did not come back");
  assert.ok(await tourShown(), "Esc in Settings ended the tour");
  assert.equal(await stepOf(), step, "the tour came back on another step");
  await settled();
  assert.ok(await page.evaluate(() => document.getElementById("tour").checkVisibility({ visibilityProperty: true })),
    "the card is not seen again");
}

test("k: a panel or the search box opened during the tour: the card stands off it (Settings: the tour waits), at 1366 x 768 and 1000 x 560", async () => {
  assert.equal(await setSeen(false), 200);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#tour", { state: "visible", timeout: 5000 });
  await settled();
  /** Next, once the card stands still (a click on a card still being placed can miss it). */
  const nextStep = async () => {
    await settled();
    await page.click("#tour-next");
  };
  for (const size of [BIG, SMALL]) {
    await page.setViewportSize(size);
    await settled();
    // Step 3: the search opened as the card says; the ring takes the box in, the card stands off it.
    while ((await stepOf()) !== "search") await nextStep();
    assert.match(await text("#tour-words"), /Ships and planes are found while their layer is on\. Places need the free place lists \(Settings, Data\)\./);
    // By the keyboard, from the card, as a keyboard user would.
    await page.focus("#tour-next");
    await page.keyboard.press("/");
    await page.waitForSelector('#search[data-open="true"]', { state: "attached" });
    await page.fill("#search-input", "tallinn");
    await sleep(600);    // the search answers (then checkOff waits for the box, ring and card to stand still)
    const withSearch = await checkOff("#search-box", size, "3-search-open");
    const box = await boxOf("#search-box");
    assert.ok(withSearch.ring.left <= box.left + 0.5 && withSearch.ring.top <= Math.max(0, box.top) + 0.5
      && withSearch.ring.right >= Math.min(size.width, box.right) - 0.5 && withSearch.ring.bottom >= box.bottom - 0.5,
    `the ring does not take in the search box: ${JSON.stringify({ withSearch, box })}`);
    // Esc in the search box is the box's own: it closes the search; the tour stays, the keyboard back on Next.
    assert.equal(await focusId(), "search-input");
    await page.keyboard.press("Escape");
    await page.waitForSelector('#search[data-open="false"]', { state: "attached" });
    assert.ok(await tourShown(), "Esc in the search box ended the tour");
    assert.equal(await focusId(), "tour-next");
    // Step 5: the Maps button opens the Map library; the card stands off it and the shade goes.
    while ((await stepOf()) !== "maps") await nextStep();
    // The keys of the looks shown, in words: "(key 1)", "(keys 1 and 2)", "(keys 1, 2, 5 and 6)".
    const keys = await page.evaluate(() => [...document.querySelectorAll(
      '#toolbar-right [aria-labelledby="style-label"] [data-style]')].filter((node) => node.checkVisibility())
      .map((node) => node.dataset.keys).sort());
    const keyWords = keys.length === 1 ? `key ${keys[0]}` : `keys ${keys.slice(0, -1).join(", ")} and ${keys.at(-1)}`;
    assert.ok((await text("#tour-words")).includes(`(${keyWords})`), `the Maps step does not say (${keyWords})`);
    assert.equal(await page.getAttribute("#tour-ring", "data-plain"), "false");
    // The Map library opened: the tour waits out of sight while Settings is open, and comes back on this step.
    await page.click("#maps-open");
    await waitsForSettings("maps", size, "5-map-library-open");
    assert.equal(await page.getAttribute("#tour-ring", "data-plain"), "false", "the shade did not come back when the Map library closed");
    // Step 6: the ship filter opened (Ships on first, as the card says).
    await nextStep();
    assert.equal(await stepOf(), "filters");
    await page.click('#toolbar-left [data-layer="ships"]');
    await until(async () => !(await page.isDisabled("#ship-filter-open")), "the ship filter stayed greyed");
    await page.click("#ship-filter-open");
    await page.waitForSelector("#ship-filter", { state: "visible" });
    await checkOff("#ship-filter", size, "6-filter-open");
    await page.click("#ship-filter-close");
    await page.waitForSelector("#ship-filter", { state: "hidden" });
    await page.click('#toolbar-left [data-layer="ships"]');
    await until(async () => (await engineState()).layers.ships === false, "Ships stayed on");
    // Steps 7 and 8: the gear (or its key) opens Settings; the tour waits on both, and comes back when it closes.
    await nextStep();
    assert.equal(await stepOf(), "settings");
    await page.click("#settings-open");
    await waitsForSettings("settings", size, "7-settings-open");
    await nextStep();
    assert.equal(await stepOf(), "keys");
    await page.focus("#tour-next");
    await page.keyboard.press(",");
    await waitsForSettings("keys", size, "8-settings-open");
    assert.equal(await focusId(), "tour-next", "the keyboard did not go back to the tour's Next");
    // Back to the start for the next size.
    while ((await stepOf()) !== "welcome") {
      await settled();
      await page.click("#tour-back");
    }
  }
  await page.setViewportSize(BIG);
  await settled();
  // Ended by the keyboard on the first open (nothing had the keyboard before): it goes to the Ships switch.
  await page.focus("#tour-next");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#tour", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.layer ?? document.activeElement?.tagName), "ships");
  await until(async () => (await tourSeen()) === true, "tour_seen was not saved");
});

test("j: nothing left this PC, no page error, no policy violation", async () => {
  await mapSettled(page);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  assert.deepEqual(await page.evaluate(() => window.__violations), []);
  void context;
});
