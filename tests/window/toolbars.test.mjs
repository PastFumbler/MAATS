// The right toolbar fits (docs/ARCHITECTURE.md, "The right toolbar's steps"):
// the real page in headless Edge against the real engine with --source fake.
// Everything in the right toolbar, from the "Map style" heading to the
// Settings gear at its foot, must be wholly in sight without scrolling, above
// the markets ribbon when it is on, at every window from 560 pixels high. Its
// steps go by its own height (container queries in styles.css), so they are
// tried on both sides of each step's edge, at the window sizes where the
// measuring found them, with the ribbon off and on.
//
// The most the toolbar can hold, tried here for real:
//   - six looks: a data folder with a COPY of the test map pack (world-z5) and
//     the made-up terrain and seabed maps (tests/helpers/tinypacks.py), so
//     Terrain and Seabed show;
//   - "No map installed" under the weather maps: an empty data folder.
// Both folders are deleted at the end; nothing is written to tests/data.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/toolbars/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, openPage, PYTHON, ROOT, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "toolbars";
const VIEWPORT = { width: 1366, height: 768 };

/**
 * The window heights (pixels) where each step of the right toolbar ends, as
 * measured: at this height the step is in use, one pixel higher it is not.
 * From the roomiest step to the smallest (styles.css: 57.1rem, 50rem,
 * 37.75rem and 30rem inside the toolbar). Below 560 pixels nothing is asked.
 */
const EDGES = {
  1000: { off: [816, 724, 564], on: [843, 751, 592] },
  1366: { off: [817, 724, 565], on: [844, 752, 592] },
  1600: { off: [854, 757, 590], on: [882, 786, 619] },
  1920: { off: [904, 802, 625], on: [934, 832, 655] },
  2560: { off: [1004, 891, 695, 571], on: [1038, 924, 728, 604] },
  3840: { off: [1067, 946, 738, 606], on: [1103, 982, 774, 642] },
};
/**
 * Where the gear at the toolbar's foot was partly cut off before these steps
 * (measured with the old stylesheet, with five looks and with the note), all
 * with the ribbon on. (1366 x 768 is not one of them: there it fitted.)
 */
const CUT_BEFORE = [[1366, 570], [1366, 660], [1600, 700], [1920, 800], [3840, 560]];

let browser, full, bare, engines = [], homes = [];

// ---------------------------------------------------------------- helpers

/** Every size to try: both sides of every step's edge, ribbon off and on, then the sizes that were cut off. */
function sizes() {
  const all = [];
  for (const [width, edges] of Object.entries(EDGES)) {
    for (const ribbon of [false, true]) {
      for (const height of edges[ribbon ? "on" : "off"]) {
        for (const h of [height, height + 1]) if (h >= 560) all.push({ width: Number(width), height: h, ribbon });
      }
    }
  }
  for (const [width, height] of CUT_BEFORE) all.push({ width, height, ribbon: true });
  return all;
}

const layers = async (page) => (await page.evaluate(async () => (await fetch("/api/state")).json())).layers;

/** The ribbon on or off (the key M, the pointer on the map), as a user would. */
async function setRibbon(page, on) {
  if ((await layers(page)).markets !== on) {
    await page.mouse.move(Math.round(page.viewportSize().width / 2), 300);
    await page.keyboard.press("m");
  }
  await page.waitForSelector("#markets", { state: on ? "visible" : "hidden", timeout: 10000 });
}

/** Two frames after a change of size: the page has laid itself out again. */
const laidOut = (page) => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** What the right toolbar looks like at the size on show, and everything wrong with it. */
const facts = (page) => page.evaluate(() => {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const box = (node) => node.getBoundingClientRect();
  const bar = document.getElementById("toolbar-right");
  const edge = box(bar);
  const top = edge.top + bar.clientTop;
  const bottom = top + bar.clientHeight;
  const ribbon = document.getElementById("markets");
  const ribbonOn = ribbon.checkVisibility() && box(ribbon).height > 0;
  const floor = ribbonOn ? Math.min(bottom, box(ribbon).top) : bottom;
  const name = (node) => node.id || node.dataset.style || node.dataset.wxmap || node.className || node.tagName;
  const problems = [];
  if (bar.scrollHeight > bar.clientHeight) problems.push(`it scrolls (${bar.scrollHeight} > ${bar.clientHeight})`);
  if (bar.scrollTop !== 0) problems.push(`scrolled by ${bar.scrollTop}`);
  // Its own size is the grid's: the --bar column (6rem) and the map's row.
  const rowHeight = innerHeight - (2.6 + 2.1 + (ribbonOn ? 2.1 : 0)) * rem;
  if (Math.abs(edge.width - 6 * rem) > 0.6 || Math.abs(edge.height - rowHeight) > 1.5) {
    problems.push(`its size is ${edge.width} x ${edge.height}, not ${6 * rem} x ${rowHeight}`);
  }
  const rows = [...bar.children].filter((node) => node.checkVisibility() && box(node).height > 0);
  // The buttons inside the two groups (the looks, the weather maps) are rows too.
  const tools = rows.flatMap((row) => (row.matches("[role=group]") ? [...row.children].filter((n) => n.checkVisibility()) : [row]));
  tools.forEach((node, index) => {
    const at = box(node);
    if (at.top < top - 0.5 || at.bottom > floor + 0.5) problems.push(`${name(node)} is not wholly in sight (${at.top.toFixed(1)}..${at.bottom.toFixed(1)} of ${top.toFixed(1)}..${floor.toFixed(1)})`);
    if (index > 0 && box(tools[index - 1]).bottom > at.top + 0.5) problems.push(`${name(tools[index - 1])} lies over ${name(node)}`);
    for (const part of node.querySelectorAll(".icon, .swatch, .tool-label")) {
      const p = box(part);
      if (p.width === 0 || !part.checkVisibility()) continue;
      if (p.left < edge.left - 0.5 || p.right > edge.right + 0.5) problems.push(`${name(node)}: its ${part.getAttribute("class")} sticks out sideways`);
      if (p.top < at.top - 0.5 || p.bottom > at.bottom + 0.5) problems.push(`${name(node)}: its ${part.getAttribute("class")} sticks out of its row`);
    }
  });
  // The gear and the "later" line: wholly in sight, above the ribbon, and nothing over them.
  const whole = (node) => {
    const at = box(node);
    const hit = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2);
    return at.height > 0 && at.top >= top - 0.5 && at.bottom <= floor + 0.5 && node.contains(hit);
  };
  const gear = document.getElementById("settings-open");
  const later = bar.querySelector(".later");
  const label = gear.querySelector(".tool-label");
  const icon = gear.querySelector(".icon");
  return {
    rem, inside: +((bar.clientHeight - parseFloat(getComputedStyle(bar).paddingTop) * 2) / rem).toFixed(2),
    looks: bar.querySelectorAll("[data-style]:not([hidden])").length,
    noMap: document.getElementById("no-map").checkVisibility(),
    ribbonOn,
    gear: whole(gear) && box(icon).bottom <= floor + 0.5 && box(label).bottom <= floor + 0.5,
    later: whole(later),
    gearBottom: +box(gear).bottom.toFixed(1), floor: +floor.toFixed(1),
    // Which step is in use: the Globe button's sign beside its word (any step), the gear's (the third).
    globeBeside: getComputedStyle(document.getElementById("globe-toggle")).gridTemplateColumns.split(" ").length > 1,
    gearBeside: getComputedStyle(gear).gridTemplateColumns.split(" ").length > 1,
    problems,
  };
});

/** Tries every size on one page; `what` says which content it holds. */
async function tryEverySize(page, what, check) {
  const failed = [];
  let ribbon = null;
  try {
    for (const size of sizes().sort((a, b) => Number(a.ribbon) - Number(b.ribbon))) {
      if (size.ribbon !== ribbon) {
        await page.setViewportSize(VIEWPORT);
        await setRibbon(page, size.ribbon);
        ribbon = size.ribbon;
      }
      await page.setViewportSize({ width: size.width, height: size.height });
      await laidOut(page);
      const seen = await facts(page);
      check(seen);
      const where = `${what} at ${size.width} x ${size.height}, ribbon ${size.ribbon ? "on" : "off"}`;
      assert.equal(seen.ribbonOn, size.ribbon, `the ribbon is not ${size.ribbon ? "on" : "off"}: ${where}`);
      if (seen.problems.length || !seen.gear || !seen.later) failed.push(`${where}: ${JSON.stringify(seen)}`);
      if (CUT_BEFORE.some(([w, h]) => w === size.width && h === size.height)) {
        await shot(page, FOLDER, `${what.replace(/\W+/g, "-")}-${size.width}x${size.height}-ribbon`, page.locator("#toolbar-right"));
      }
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
    await setRibbon(page, false);
  }
  assert.deepEqual(failed, [], `the right toolbar does not fit:\n${failed.join("\n")}`);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: every file COPIED (never linked), and the made-up terrain and seabed maps.
  const home = mkdtempSync(join(tmpdir(), "maats-toolbars-"));
  homes.push(home);
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"), "terrain-z7:terrain:7",
    "seabed-z7:seabed:2"], { encoding: "utf8" });
  assert.equal(made.status, 0, `the made-up terrain and seabed maps could not be made: ${made.stderr}`);
  // An empty one: a fresh install without a map.
  const empty = mkdtempSync(join(tmpdir(), "maats-toolbars-bare-"));
  homes.push(empty);
  browser = await launchBrowser();
  for (const [folder, set] of [[home, (opened) => { full = opened; }], [empty, (opened) => { bare = opened; }]]) {
    const port = await freePort();
    engines.push(await startTestEngine(port, folder));
    const opened = await openPage(browser, port, VIEWPORT);
    await opened.page.evaluate(() => document.fonts.ready);
    set(opened);
  }
  await full.page.waitForSelector('#toolbar-right [data-style="terrain"]', { state: "visible", timeout: 10000 });
  await full.page.waitForSelector('#toolbar-right [data-style="seabed"]', { state: "visible", timeout: 10000 });
  await bare.page.waitForSelector("#no-map", { state: "visible", timeout: 10000 });
});

after(async () => {
  await browser?.close();
  for (const engine of engines) await stopEngine(engine);
  for (const folder of homes) rmSync(folder, { recursive: true, force: true });
});

test("a: six looks (Terrain and Seabed installed): everything fits, the gear and the \"later\" line in sight, at every step's edge", async () => {
  await tryEverySize(full.page, "six looks", (seen) => {
    assert.equal(seen.looks, 6);
    assert.equal(seen.noMap, false);
  });
});

test("b: no map installed: the note under the weather maps, and still everything fits at every step's edge", async () => {
  await tryEverySize(bare.page, "no map", (seen) => {
    assert.equal(seen.looks, 4);
    assert.equal(seen.noMap, true);
  });
});

test("c: where the gear was cut off (1366 x 570, 1366 x 660, 1600 x 700, 1920 x 800, 3840 x 560, ribbon on) it is now whole, above the ribbon", async () => {
  for (const { page } of [full, bare]) {
    await setRibbon(page, true);
    try {
      for (const [width, height] of CUT_BEFORE) {
        await page.setViewportSize({ width, height });
        await laidOut(page);
        const seen = await facts(page);
        const where = `${width} x ${height}: ${JSON.stringify(seen)}`;
        assert.ok(seen.ribbonOn, `the ribbon is not on at ${where}`);
        assert.ok(seen.gear, `the Settings gear is not wholly in sight above the ribbon at ${where}`);
        assert.ok(seen.later, `the "later" line is not wholly in sight above the ribbon at ${where}`);
        assert.ok(seen.gearBottom <= seen.floor + 0.5, `the gear goes under the ribbon at ${where}`);
        assert.deepEqual(seen.problems, [], where);
      }
    } finally {
      await page.setViewportSize(VIEWPORT);
      await setRibbon(page, false);
    }
  }
});

test("d: roomy where there is room: at 1366 x 900 and 1920 x 1080 every sign stands above its word, ribbon off and on", async () => {
  const { page } = full;
  try {
    for (const ribbon of [false, true]) {
      await setRibbon(page, ribbon);
      for (const size of [{ width: 1366, height: 900 }, { width: 1920, height: 1080 }]) {
        await page.setViewportSize(size);
        await laidOut(page);
        const seen = await facts(page);
        const where = `${size.width} x ${size.height}, ribbon ${ribbon ? "on" : "off"}: ${JSON.stringify(seen)}`;
        assert.ok(!seen.globeBeside && !seen.gearBeside, `a compact step is in use at ${where}`);
        assert.ok(seen.gear && seen.later, where);
        assert.deepEqual(seen.problems, [], where);
        await shot(page, FOLDER, `d-${size.width}x${size.height}${ribbon ? "-ribbon" : ""}`, page.locator("#toolbar-right"));
      }
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
    await setRibbon(page, false);
  }
});

test("e: the left toolbar fits too at the smallest and the widest low windows, ribbon on", async () => {
  const { page } = full;
  await setRibbon(page, true);
  try {
    for (const size of [{ width: 1000, height: 560 }, { width: 1920, height: 560 }, { width: 3840, height: 560 }]) {
      await page.setViewportSize(size);
      await laidOut(page);
      const fits = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-left");
        const edge = bar.getBoundingClientRect();
        const later = bar.querySelector(".later").getBoundingClientRect();
        const ribbon = document.getElementById("markets").getBoundingClientRect();
        return { fits: bar.scrollHeight <= bar.clientHeight, later: later.bottom <= Math.min(edge.bottom, ribbon.top) + 0.5 };
      });
      assert.ok(fits.fits && fits.later, `the left toolbar does not fit at ${size.width} x ${size.height}: ${JSON.stringify(fits)}`);
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
    await setRibbon(page, false);
  }
});

test("f: nothing left this PC, no page error", async () => {
  await sleep(200);
  for (const { external, errors } of [full, bare]) {
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  }
});
