// The right toolbar's Maps button (docs/ARCHITECTURE.md, "The Maps button"):
// the real page in headless Edge against the real engine with --source fake,
// in a scratch data folder of its own. Into it go a COPY of the test pack's
// fonts, symbols and small street map (world-z5), and the made-up terrain pack
// (tests/helpers/tinypacks.py), so that all five looks are in the toolbar.
// The stand-in download is the engine's made-up one (--source fake): it takes
// about six seconds and writes nothing. A second engine with an empty data
// folder shows the "No map installed" note. Both folders are deleted at the
// end; nothing is written to tests/data.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/mapsbutton/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, mapSettled, openPage, PYTHON, ROOT, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "mapsbutton";
const VIEWPORT = { width: 1366, height: 768 };
const LOOKS = ["ops", "dark", "light", "neon", "terrain"];
const TIP = "Maps: see, download and remove maps (Settings, Data, Map library)";

let port, home, bare, engine, browser, page, context, external, errors;

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
}

// ---------------------------------------------------------------- helpers

const text = async (selector, on = page) => ((await on.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const isOpen = async (on = page) => (await on.getAttribute("#settings-panel", "data-open")) === "true";
const pressed = () => page.$$eval("#toolbar-right button[data-style]", (buttons) =>
  buttons.filter((one) => one.getAttribute("aria-pressed") === "true").map((one) => one.dataset.style));
/** The engine's own job, asked as the page asks. */
const engineJob = () => page.evaluate(async () => (await (await fetch("/api/maps/download",
  { headers: { "X-MAATS-Page": "1" } })).json()).job);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function closePanel(on = page) {
  if (await isOpen(on)) await on.click("#settings-close");
  await on.waitForSelector("#settings-panel", { state: "hidden" });
}

/** Where the Settings panel stands: the tab in front, the Data tab's scroll, what has the focus, the heading in sight. */
const panelFacts = (on = page) => on.evaluate(() => {
  const data = document.getElementById("settings-data");
  const head = document.getElementById("maps-head").getBoundingClientRect();
  const inside = data.getBoundingClientRect();
  return {
    open: document.getElementById("settings-panel").dataset.open === "true",
    front: document.querySelector("#settings-tabs [aria-selected=true]")?.dataset.section ?? null,
    dataShown: !data.hidden,
    scrollTop: data.scrollTop,
    focus: document.activeElement?.id ?? null,
    headSeen: head.top >= inside.top - 0.5 && head.bottom <= inside.bottom + 0.5,
  };
});

/** The right toolbar: whether it scrolls, and where the Maps button stands among the looks and the weather maps. */
const toolbarFacts = (on = page) => on.evaluate(() => {
  const bar = document.getElementById("toolbar-right");
  const box = (node) => node.getBoundingClientRect();
  const looks = [...bar.querySelectorAll("button[data-style]")].filter((one) => !one.hidden);
  const maps = document.getElementById("maps-open");
  return {
    fits: bar.scrollHeight <= bar.clientHeight, scroll: bar.scrollHeight, client: bar.clientHeight,
    looks: looks.length,
    under: box(maps).top >= box(looks[looks.length - 1]).bottom - 0.5,
    above: box(maps).bottom <= box(document.getElementById("wxmaps-label")).top + 0.5,
    inBar: box(maps).bottom <= box(bar).bottom + 0.5 && box(maps).top >= box(bar).top - 0.5,
    gearSeen: box(document.getElementById("settings-open")).bottom <= box(bar).bottom + 0.5,
  };
});

const tooltip = () => page.evaluate(() => {
  const tip = document.getElementById("tooltip");
  return tip.hidden ? null : tip.textContent.replace(/\s+/g, " ").trim();
});

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: every file COPIED (never linked).
  home = mkdtempSync(join(tmpdir(), "maats-mapsbutton-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  // The made-up terrain pack: the fifth look.
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"),
    "terrain-z7:terrain:7"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  bare = mkdtempSync(join(tmpdir(), "maats-mapsbutton-bare-"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, context, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.waitForSelector('#toolbar-right button[data-style="terrain"]', { state: "visible" });
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [8, 46], zoom: 4 }));
  await mapSettled(page);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (const folder of [home, bare]) if (folder) rmSync(folder, { recursive: true, force: true });
});

test("a: the Maps button stands directly under the map styles, above the weather maps; its words, sign, key and tip", async () => {
  const placed = await page.evaluate(() => {
    const maps = document.getElementById("maps-open");
    // (Since 5 December 2026 the Globe button stands between the looks and Maps: docs/ARCHITECTURE.md, "Globe";
    // since 6 December 2026 Day and night stands under the Globe: "Day and night".)
    const dayNight = maps.previousElementSibling;
    const globe = dayNight?.id === "daynight-toggle" ? dayNight.previousElementSibling : null;
    return {
      after: globe?.id === "globe-toggle" ? globe.previousElementSibling?.getAttribute("aria-labelledby") ?? null : null,
      sign: maps.querySelector("use")?.getAttribute("href") ?? null,
    };
  });
  assert.equal(placed.after, "style-label", "the Maps button does not follow the map styles, the Globe and Day and night buttons");
  assert.equal(placed.sign, "#i-maps");
  const facts = await toolbarFacts();
  assert.equal(facts.looks, 5);
  assert.ok(facts.under && facts.above, `the Maps button is not between the looks and the weather maps: ${JSON.stringify(facts)}`);
  assert.equal(await text("#maps-open"), "Maps");
  assert.equal(await page.getAttribute("#maps-open", "aria-keyshortcuts"), "L");
  assert.equal(await page.getAttribute("#maps-open", "data-keys"), "L");
  assert.equal(await page.getAttribute("#maps-open", "aria-controls"), "settings-panel");
  assert.equal(await page.getAttribute("#maps-open", "data-tip"), TIP);
  assert.equal(await page.getAttribute("#maps-open", "aria-description"), TIP);
  assert.ok(await page.isHidden("#maps-busy"), "the button says a map is downloading");
  await page.hover("#maps-open");
  await until(async () => (await tooltip()) === `${TIP}L`, async () => `the tooltip says ${await tooltip()}`);
  await shot(page, FOLDER, "a-toolbar-1366x768", page.locator("#toolbar-right"));
  await page.mouse.move(683, 400);
});

test("b: a click opens Settings on the Data tab at the Map library, the focus on it, on each of the five looks", async () => {
  for (const [index, look] of LOOKS.entries()) {
    await page.mouse.move(683, 400);
    await page.keyboard.press(String(index + 1));
    await until(async () => (await pressed()).join() === look, async () => `the looks pressed: ${await pressed()}`);
    // Settings left on another tab first: the button brings the Data tab to the front.
    await page.click("#settings-open");
    await page.click("#settings-tab-display");
    await closePanel();
    await page.click("#maps-open");
    await until(async () => (await panelFacts()).open, "Settings did not open");
    await until(async () => (await page.$$eval("#maps-list li", (rows) => rows.length)) > 0,
      "the Map library's rows never came");
    const facts = await panelFacts();
    assert.deepEqual(facts, { open: true, front: "data", dataShown: true, scrollTop: 0, focus: "maps-head", headSeen: true },
      `on ${look}`);
    await shot(page, FOLDER, `b-open-${look}`);
    await closePanel();
  }
  // Settings already open on the Data tab, scrolled down: back to the library's top.
  await page.click("#maps-open");
  await until(async () => (await panelFacts()).open, "Settings did not open");
  await page.evaluate(() => { document.getElementById("settings-data").scrollTop = 1e6; });
  assert.ok(await page.evaluate(() => document.getElementById("settings-data").scrollTop) > 0, "the Data tab does not scroll");
  await page.click("#maps-open");
  assert.deepEqual(await panelFacts(),
    { open: true, front: "data", dataShown: true, scrollTop: 0, focus: "maps-head", headSeen: true });
  // The button never closes the panel: Esc does.
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  await page.keyboard.press("1");
  await until(async () => (await pressed()).join() === "ops", "Operations was not chosen again");
});

test("c: the L key and the keyboard on the button do the same; Esc closes and the focus goes back", async () => {
  await page.mouse.move(683, 400);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("l");
  await until(async () => (await panelFacts()).open, "L did not open Settings");
  assert.deepEqual(await panelFacts(),
    { open: true, front: "data", dataShown: true, scrollTop: 0, focus: "maps-head", headSeen: true });
  // The focus box stands clear of the heading's letters (REVIEWED: it lay on them).
  assert.ok(await page.evaluate(() => {
    const head = document.getElementById("maps-head");
    return head.matches(":focus-visible") && parseFloat(getComputedStyle(head).outlineOffset) > 0;
  }), "the focus box of the Map library's heading lies on its letters");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "settings-open");
  // Shift+L too (the shortcuts do not mind the case).
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Shift+L");
  await until(async () => (await panelFacts()).open, "Shift+L did not open Settings");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  // Enter on the button: the focus on the library, and back on the button after Esc.
  await page.focus("#maps-open");
  await page.keyboard.press("Enter");
  await until(async () => (await panelFacts()).focus === "maps-head", async () => JSON.stringify(await panelFacts()));
  await page.keyboard.press("Escape");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "maps-open");
  // Typed into the search box, an L is a letter.
  await page.keyboard.press("/");
  await page.waitForSelector("#search-input", { state: "visible" });
  await page.keyboard.type("l");
  await sleep(200);
  assert.ok(!(await isOpen()), "an L typed into the search box opened Settings");
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.activeElement?.blur());
});

test("d: a dot on the button while a map downloads (the stand-in download), its progress in the tooltip", async () => {
  // Started in the library, then Settings is closed: the button keeps asking by itself.
  await page.click("#maps-open");
  await until(async () => (await page.$$eval("#maps-list li", (rows) => rows.length)) > 0, "no rows");
  await page.click('#maps-list li[data-map="world-z8"] .map-get');
  await page.waitForSelector("#maps-busy", { state: "visible" });
  await closePanel();
  assert.equal((await engineJob()).state, "running");
  assert.equal(await page.getAttribute("#maps-open", "data-busy"), "true");
  // The tooltip says how far it has got, and follows it while it is on show (the pointer never moves).
  await page.hover("#maps-open");
  const seen = new Set();
  const look = async () => {
    const words = await tooltip();
    if (words) seen.add(words);
    return words ?? "";
  };
  const downloading =
    /^A map is downloading: Basic\. Downloading: \d[\d.]* (bytes|KB|MB) of 534 MB · .* left\. Click to see it\.L$/;
  await until(async () => downloading.test(await look()), async () => `the tooltip says ${await tooltip()}`);
  assert.match(await page.getAttribute("#maps-open", "aria-description"), /^A map is downloading: Basic\./);
  await shot(page, FOLDER, "d-downloading-tooltip");
  await shot(page, FOLDER, "d-downloading-button", page.locator("#maps-open"));
  // When it ends, the dot goes and the tooltip says what the button does again, still on show.
  await until(async () => (await look()) === `${TIP}L`, async () => `the tooltip says ${await tooltip()}`, 20000);
  assert.equal((await engineJob()).state, "done");
  assert.ok(await page.isHidden("#maps-busy"));
  assert.equal(await page.getAttribute("#maps-open", "data-busy"), "false");
  assert.ok([...seen].some((words) => downloading.test(words)) && seen.has(`${TIP}L`),
    `the tooltip did not follow the download: ${[...seen].join(" | ")}`);
  await page.mouse.move(683, 400);
});

test("e: a download that was running before a reload is marked when the page starts", async () => {
  const started = await page.evaluate(async () => (await fetch("/api/maps/download", {
    method: "POST", headers: { "X-MAATS-Page": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ id: "world-z10" }),
  })).status);
  assert.equal(started, 202);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.waitForSelector("#maps-busy", { state: "visible", timeout: 5000 });
  assert.match(await page.getAttribute("#maps-open", "data-tip"), /^A map is downloading: Standard\./);
  // The dot takes no room: the toolbar still fits at the smallest window.
  await page.setViewportSize({ width: 1000, height: 560 });
  await sleep(200);
  const small = await toolbarFacts();
  assert.ok(small.fits && small.inBar && small.gearSeen, `the right toolbar does not fit at 1000 x 560: ${JSON.stringify(small)}`);
  if ((await engineJob()).state === "running") {
    assert.ok(await page.isVisible("#maps-busy"));
    await shot(page, FOLDER, "e-downloading-1000x560", page.locator("#toolbar-right"));
  }
  await page.setViewportSize(VIEWPORT);
  await until(async () => (await engineJob()).state === "done", "the made-up download never ended", 20000);
  await page.waitForSelector("#maps-busy", { state: "hidden", timeout: 6000 });
});

test("f: the right toolbar fits without scrolling at 1000 x 560 and 1366 x 768 with five looks", async () => {
  for (const [width, height] of [[1000, 560], [1366, 768]]) {
    await page.setViewportSize({ width, height });
    await sleep(300);
    const facts = await toolbarFacts();
    assert.equal(facts.looks, 5);
    assert.ok(facts.fits, `the right toolbar scrolls at ${width} x ${height}: ${facts.scroll} > ${facts.client}`);
    assert.ok(facts.under && facts.above && facts.inBar && facts.gearSeen,
      `at ${width} x ${height}: ${JSON.stringify(facts)}`);
    // The dot (shown here by hand) and its 2 px ring stay clear of the word "Maps" (REVIEWED: at
    // 1000 x 560, with the sign beside the word, the ring touched the M).
    const dot = await page.evaluate(() => {
      const busy = document.getElementById("maps-busy");
      const was = busy.hidden;
      busy.hidden = false;
      const mark = busy.getBoundingClientRect();
      const word = document.querySelector("#maps-open .tool-label").getBoundingClientRect();
      busy.hidden = was;
      return { right: mark.right, bottom: mark.bottom, left: word.left, top: word.top };
    });
    assert.ok(dot.right + 2 <= dot.left + 0.5 || dot.bottom + 2 <= dot.top + 0.5,
      `at ${width} x ${height} the dot lies on the word: ${JSON.stringify(dot)}`);
    await shot(page, FOLDER, `f-toolbar-${width}x${height}`, page.locator("#toolbar-right"));
  }
  await page.setViewportSize(VIEWPORT);
});

test("g: with no map installed, the note opens the library too, and the toolbar fits at 1000 x 560", async () => {
  const barePort = await freePort();
  const bareEngine = await startTestEngine(barePort, bare);
  try {
    const opened = await openPage(browser, barePort, { width: 1000, height: 560 }, prepare);
    const small = opened.page;
    try {
      await small.waitForSelector("#no-map", { state: "visible" });
      const facts = await toolbarFacts(small);
      assert.equal(facts.looks, 4);
      assert.ok(facts.fits && facts.under && facts.above && facts.gearSeen,
        `with no map at 1000 x 560: ${JSON.stringify(facts)}`);
      assert.equal(await text("#no-map-open", small), "No map installed");
      assert.match(await small.getAttribute("#no-map-open", "data-tip"), /^Open the Map library \(Settings, Data\).*get_pack\.py/);
      await shot(small, FOLDER, "g-no-map-1000x560", small.locator("#toolbar-right"));
      await small.click("#no-map-open");
      await until(async () => (await panelFacts(small)).open, "the note did not open Settings");
      assert.deepEqual(await panelFacts(small),
        { open: true, front: "data", dataShown: true, scrollTop: 0, focus: "maps-head", headSeen: true });
      await shot(small, FOLDER, "g-no-map-library");
      await closePanel(small);
      // By keyboard: Esc puts the focus back on the note; and on the gear once the note has gone
      // (a map came in meanwhile), never nowhere (REVIEWED: focus() on the hidden note did nothing).
      await small.focus("#no-map-open");
      await small.keyboard.press("Enter");
      await until(async () => (await panelFacts(small)).focus === "maps-head", "Enter on the note did not open the library");
      await small.keyboard.press("Escape");
      await small.waitForSelector("#settings-panel", { state: "hidden" });
      assert.equal(await small.evaluate(() => document.activeElement?.id), "no-map-open");
      await small.keyboard.press("Enter");
      await until(async () => (await panelFacts(small)).focus === "maps-head", "Enter on the note did not open the library");
      await small.evaluate(() => { document.getElementById("no-map").hidden = true; });
      await small.keyboard.press("Escape");
      await small.waitForSelector("#settings-panel", { state: "hidden" });
      assert.equal(await small.evaluate(() => document.activeElement?.id), "settings-open");
      await small.evaluate(() => { document.getElementById("no-map").hidden = false; });
      // The Maps button works with no map too.
      await small.click("#maps-open");
      await until(async () => (await panelFacts(small)).focus === "maps-head", "the Maps button did not open the library");
      await closePanel(small);
      assert.deepEqual(opened.external, []);
    } finally {
      await opened.context.close();
    }
  } finally {
    await stopEngine(bareEngine);
  }
});

test("h: nothing left this PC and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  void context;
});
