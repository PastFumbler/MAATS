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
//   - the most looks (four since 0.3.26, when the Dark, Light and Neon looks
//     were taken out): a data folder with a COPY of the test map pack
//     (world-z5) and the made-up satellite, terrain and seabed maps
//     (tests/helpers/tinypacks.py), so Satellite, Terrain and Seabed show;
//   - "No map installed" under the weather maps: an empty data folder.
// Both folders are deleted at the end; nothing is written to tests/data.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/toolbars/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "toolbars";
const VIEWPORT = { width: 1366, height: 768 };

/**
 * The window heights (pixels) where each step of the right toolbar ends, as
 * measured: at this height the step is in use, one pixel higher it is not.
 * From the roomiest step to the smallest (styles.css: 57.1rem, 50rem,
 * 37.75rem and 30rem inside the toolbar). Below 560 pixels nothing is asked.
 * Measured again on 16 December 2026, when the strips grew (stage R1 of the new
 * look: the top strip 2.9rem, the bottom strip 2.5rem, the ribbon 2.3rem): every
 * step begins 9 to 15 pixels higher than before.
 */
const EDGES = {
  1000: { off: [825, 733, 573], on: [855, 763, 603] },
  1366: { off: [826, 734, 574], on: [856, 763, 604] },
  1600: { off: [863, 767, 600], on: [894, 798, 631] },
  1920: { off: [914, 812, 635], on: [947, 845, 668] },
  2560: { off: [1016, 902, 706, 582], on: [1052, 939, 743, 619] },
  3840: { off: [1079, 958, 750, 618], on: [1118, 997, 789, 657] },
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
  const rowHeight = innerHeight - (2.9 + 2.5 + (ribbonOn ? 2.3 : 0)) * rem;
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
  // A data folder of the test's own: every file COPIED (never linked), and the made-up satellite, terrain and
  // seabed maps.
  const home = mkdtempSync(join(tmpdir(), "maats-toolbars-"));
  homes.push(home);
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7", "seabed-z7:seabed:2");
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
  await full.page.waitForSelector('#toolbar-right [data-style="satellite"]', { state: "visible", timeout: 10000 });
  await full.page.waitForSelector('#toolbar-right [data-style="terrain"]', { state: "visible", timeout: 10000 });
  await full.page.waitForSelector('#toolbar-right [data-style="seabed"]', { state: "visible", timeout: 10000 });
  await bare.page.waitForSelector("#no-map", { state: "visible", timeout: 10000 });
});

after(async () => {
  await browser?.close();
  for (const engine of engines) await stopEngine(engine);
  for (const folder of homes) rmSync(folder, { recursive: true, force: true });
});

test("a: the most looks (Satellite, Terrain and Seabed installed): everything fits, the gear and the \"later\" line in sight, at every step's edge", async () => {
  await tryEverySize(full.page, "four looks", (seen) => {
    assert.equal(seen.looks, 4);
    assert.equal(seen.noMap, false);
  });
});

test("b: no map installed: the note under the weather maps, and still everything fits at every step's edge", async () => {
  await tryEverySize(bare.page, "no map", (seen) => {
    assert.equal(seen.looks, 1);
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

test("e2: the left toolbar's eleven switches fit, off and every one on, at 1000 to 1920 wide and 560 to 900 high and at every step's edge, ribbon off and on", async () => {
  // The steps (styles.css, container toolbar-left): side by side from 68.1rem inside down, every row lower from
  // 41.6rem, the smallest from 35.2rem (and from 24.95rem, in the lowest toolbar alone, the switches without their
  // last padding: still "smallest" here). The window height where each begins, at a width: the strips (2.9rem and
  // 2.5rem), the ribbon (2.3rem) and the toolbar's padding (1rem) added, in that width's rem.
  const STEPS = [68.1, 41.6, 35.2];
  const remAt = (width) => Math.min(17, Math.max(13, 0.0025 * width + 9.6));
  const standAt = (width, height, ribbon) => {
    const inside = height / remAt(width) - (2.9 + 2.5 + 1 + (ribbon ? 2.3 : 0));
    const edges = STEPS.map((step) => Math.abs(inside - step) * remAt(width));
    if (edges.some((px) => px < 2)) return null;
    return inside > STEPS[0] ? "one above the other" : inside > STEPS[1] ? "side by side" : inside > STEPS[2] ? "lower" : "smallest";
  };
  const sizesFor = (ribbon) => {
    const all = [];
    for (const width of [1000, 1366, 1600, 1920]) {
      const heights = new Set();
      for (let height = 560; height <= 900; height += 20) heights.add(height);
      for (const step of STEPS) {
        const edge = Math.floor((step + 2.9 + 2.5 + 1 + (ribbon ? 2.3 : 0)) * remAt(width));
        for (const h of [edge - 1, edge, edge + 1, edge + 2]) if (h >= 560 && h <= 1100) heights.add(h);
      }
      for (const height of [...heights].sort((a, b) => a - b)) all.push({ width, height });
    }
    all.push({ width: 2560, height: 560 }, { width: 3840, height: 560 });
    return all;
  };
  const leftFacts = (page) => page.evaluate(() => {
    const bar = document.getElementById("toolbar-left");
    const box = (node) => node.getBoundingClientRect();
    const name = (node) => node.id || node.dataset.layer || node.className || node.tagName;
    const check = () => {
      const edge = box(bar);
      const top = edge.top + bar.clientTop;
      const bottom = top + bar.clientHeight;
      const ribbon = document.getElementById("markets");
      const floor = ribbon.checkVisibility() && box(ribbon).height > 0 ? Math.min(bottom, box(ribbon).top) : bottom;
      const problems = [];
      if (bar.scrollHeight > bar.clientHeight) problems.push(`it scrolls (${bar.scrollHeight} > ${bar.clientHeight})`);
      const rows = [...bar.children].filter((node) => node.checkVisibility() && box(node).height > 0);
      rows.forEach((node, index) => {
        const at = box(node);
        if (at.top < top - 0.5 || at.bottom > floor + 0.5) problems.push(`${name(node)} is not wholly in sight`);
        if (index > 0 && box(rows[index - 1]).bottom > at.top + 0.5) problems.push(`${name(rows[index - 1])} lies over ${name(node)}`);
        for (const part of node.querySelectorAll(".icon, .tool-label, .tool-value")) {
          const p = box(part);
          if (p.width === 0 || !part.checkVisibility()) continue;
          if (p.left < edge.left - 0.5 || p.right > edge.right + 0.5) problems.push(`${name(node)}: its ${part.getAttribute("class")} sticks out sideways`);
          if (p.top < at.top - 0.5 || p.bottom > at.bottom + 0.5) problems.push(`${name(node)}: its ${part.getAttribute("class")} sticks out of its row`);
        }
      });
      // A value that says nothing shows nothing (not even a sign standing in for the empty line it keeps).
      for (const value of bar.querySelectorAll(".tool-value")) {
        if (value.textContent === "" && box(value).width >= 1) problems.push(`an empty value shows something (${box(value).width} px wide)`);
      }
      const heights = new Set([...bar.querySelectorAll(".tool")].map((tool) => Math.round(box(tool).height)));
      if (heights.size !== 1) problems.push(`the switches are not all as high: ${[...heights]}`);
      return problems;
    };
    const off = check();
    // Every switch on and saying the most it says ("13 of 16"), measured in the same moment and put back.
    const tools = [...bar.querySelectorAll(".tool")];
    const kept = tools.map((tool) => [tool.getAttribute("aria-pressed"), tool.querySelector(".tool-value").textContent]);
    for (const tool of tools) {
      tool.setAttribute("aria-pressed", "true");
      tool.querySelector(".tool-value").textContent = "13 of 16";
    }
    const on = check();
    tools.forEach((tool, index) => {
      tool.setAttribute("aria-pressed", kept[index][0]);
      tool.querySelector(".tool-value").textContent = kept[index][1];
    });
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const tool = getComputedStyle(bar.querySelector(".tool"));
    const stand = parseFloat(getComputedStyle(bar.querySelector(".tool .icon")).width) < 1.25 * rem - 0.5 ? "smallest"
      : parseFloat(tool.paddingTop) < 0.2 * rem - 0.5 ? "lower"
      : tool.gridTemplateColumns.split(" ").length > 1 ? "side by side" : "one above the other";
    const label = document.querySelector('#toolbar-left [data-layer="advisories"] .tool-label');
    return { off, on, stand, count: tools.length, label: label.getBoundingClientRect().height / rem };
  });
  const { page } = full;
  const failed = [];
  try {
    for (const ribbon of [false, true]) {
      await page.setViewportSize(VIEWPORT);
      await setRibbon(page, ribbon);
      for (const { width, height } of sizesFor(ribbon)) {
        await page.setViewportSize({ width, height });
        await laidOut(page);
        const seen = await leftFacts(page);
        const where = `${width} x ${height}, ribbon ${ribbon ? "on" : "off"}`;
        assert.equal(seen.count, 11);
        if (seen.off.length || seen.on.length) failed.push(`${where}: ${JSON.stringify(seen)}`);
        const expected = standAt(width, height, ribbon);
        if (expected && seen.stand !== expected) failed.push(`${where}: the switches stand ${seen.stand}, not ${expected}`);
        // "Travel advice" on one line, whatever the step ("Advice" in the compact ones).
        if (seen.label > 1.6) failed.push(`${where}: the Travel advice label takes two lines`);
        if ((width === 1000 && height === 560) || (width === 1920 && height === 900) || (width === 3840 && height === 560)) {
          await shot(page, FOLDER, `e2-left-${width}x${height}${ribbon ? "-ribbon" : ""}`, page.locator("#toolbar-left"));
        }
      }
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
    await setRibbon(page, false);
  }
  assert.deepEqual(failed, [], `the left toolbar does not fit:\n${failed.join("\n")}`);
});

test("f: nothing left this PC, no page error", async () => {
  await sleep(200);
  for (const { external, errors } of [full, bare]) {
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  }
});
