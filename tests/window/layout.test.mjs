// The whole window's layout in the new look (docs/research/ui-overhaul/DESIGN.md, sections 4, 5 and 14.3):
// the real page in headless Edge against the real engine with `--source fake`.
//
// Stage R1's first two steps: the bars' heights, the two slots at the top of the map (the Notes slot at the
// top left, the Alert slot at the top middle; the rules are in window/src/slotlogic.ts and tested there), the
// two allow-lists every later step and stage must keep to (what may still stand over the map, and what may
// still be under 28 pixels high), and the top and bottom bars' fixed plan with the Feeds pop-up (g). Step 3 adds
// the tracking strip over the top of the side panel and the card's cross under it (h); step 4 the map's own
// buttons, the scale and the place bar at the bottom of the map, clear of the weather card, the From satellites
// card and the race note (i). Step 5 adds the right-click menu and the final check of ten states (j): no two slot
// boxes overlap, nothing stands over the map that is on no list, nothing in sight is too small to press, and no
// button prints a key (no "Esc" anywhere).
//
// Nothing is staged: the filters are set over the page's own bus, as the filter panels do; the banner is a
// made-up item that ARRIVES at the engine (POST /api/test/news, which exists only with the fake source).
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/layout/.

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "layout";
/**
 * The sizes the design is drawn for, and the smallest window: the app's window cannot be smaller than 1000 x 600
 * (engine/shell.py, min_size), which leaves about 1000 x 560 inside it, the size most of the window tests use.
 */
const SIZES = [[1366, 768], [1600, 900], [1920, 1080], [1000, 600], [1000, 560]];
/** A made-up moment: 16 December 2026, 12:00 UTC (the Moon a little before its first quarter), as moon.test.mjs. */
const MOMENT = Date.parse("2026-12-16T12:00:00Z");

/** The boxes of the slots: no two of those that show may overlap. */
const SLOT_BOXES = ["#slot-notes", "#slot-alert", "#area-news", "#dock-handle", "#map-controls", "#scale", "#place-bar"];

/**
 * What may still stand over the map after stage R1, beside the two slots. A stage may never add to this list:
 * each later stage takes entries out (R2 the filter panels and Favourites, R3a "Look for news in this area"
 * and the News handle, and so on).
 */
const STILL_OVER_THE_MAP = ["#ship-filter", "#favourites", "#advisories", "#dock-handle", "#wxcard", "#space", "#races-note",
  "#area-news", "#market-chart", "#camera-sources"];
/**
 * Always allowed over the map, beside the two slots: the light pop-ups and the menu that open only when asked for,
 * and the slots at the bottom (the map's own buttons, the scale, the place bar).
 */
const ALWAYS_OVER_THE_MAP = ["#feeds-popup", "#context-menu", "#map-controls", "#scale", "#place-bar"];
/**
 * Never counted as "over the map": what follows the pointer, and what is open only for the moment of a click
 * (the hover card, the weather under the pointer, tooltips, the ring menus, their lists and the keyboard's
 * stand-ins for the group markers, a pinned market figure, Credits, What's new, the tour), and Settings, a
 * window in the middle over a dimmed backdrop (AMENDMENTS.md A1), like What's new.
 */
const NEVER_COUNTED = ["#hover-card", "#wx-here", "#tooltip", "#camera-ring", "#camera-ring-more", "#camera-group-keys",
  "#marker-ring", "#marker-ring-more", "#marker-group-keys", "#market-card", "#credits-panel", "#whats-new", "#tour",
  "#settings-backdrop", "#settings-panel"];

/**
 * What may still be under 28 pixels (at the 13 px unit) high after stage R1. A stage may never add to this
 * list; a control found small that is not on it is made 28 pixels in the stage that finds it. (The check runs
 * with Settings closed: what is small inside it waits for stage R4, which re-sorts it.)
 */
const STILL_SMALL = [
  "#ship-filter-open", "#plane-filter-open", "#outbreaks-open", "#favourites-open",
  "#hazard-filter-open",                                                             // toolbar small button like #outbreaks-open, leaves in R2
  ".news-pin",                                                                       // the news pins
  '#details button:not(#dock-close):not([role="tab"])',                             // the small buttons inside the cards
  "#details a[href]",                                                                // and their links (a photo's credit): R3b
  ".advisory-page",
  "#hazard-filters button", "#hazard-filters label",                                  // the hazard filter's rows
  ".settings-button", ".setting-switch",
];
/**
 * Small until the stage named rebuilds them (a selector, or one only for windows under `under` px high).
 * - R2 replaces the two toolbars with the rail, where every button is 32 pixels or more. Measured (stage R1,
 *   Weather on, its three map buttons in the right toolbar): Globe and Maps 23.4 px at 1366 x 768 and 20.1 at
 *   1000 x 560, Day and night 31.6 and 26.1, Settings 21.4 at 1000 x 560. The left toolbar's switches are 33 px
 *   at 1000 x 600 and over, and 23.6 at 1000 x 560 with the markets' ribbon taking its row: only there are they
 *   let off. Every other switch of both toolbars is checked.
 * - R3a moves the Travel advice panel into its drawer: its own controls (fold 24.7 px, its find box 23.4, the
 *   colours switch 20.2, the sorting and the governments' least levels 17.9, its notices line 12.8) wait for it.
 */
const SMALL_UNTIL_LATER = [
  "#globe-toggle", "#daynight-toggle", "#maps-open", "#settings-open",                                      // R2
  { selector: "#toolbar-left .tool", under: 600 },                                                         // R2
  "#advisories button", "#advisories input", "#advisories select", "#advisories summary",                  // R3a
];
/**
 * Pairs that stand over the map apart from the slots and must never meet (until the stage named moves the first):
 * the Travel advice panel keeps clear of the map's own buttons and of the Notes slot (R3a).
 */
const KEEP_CLEAR = [["#advisories", "#map-controls"], ["#advisories", "#slot-notes"], ["#advisories", "#place-bar"]];

let port, home, engine, browser, page, external, errors;

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const engineState = () => page.evaluate(async () => (await fetch("/api/state")).json());
/** Two frames: the page has laid itself out again. */
const laidOut = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
/** The pointer on the map, well under the slots: it holds no note and rests on nothing. */
const pointerAway = async () => {
  const { width, height } = page.viewportSize();
  await page.mouse.move(Math.round(width / 3), Math.round(height * 0.7));
};

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(100);
  }
}

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

async function resize(width, height) {
  await page.setViewportSize({ width, height });
  await laidOut();
  await slidesSettled(page);
  await pointerAway();
  // The slots are placed a frame after the map's box changed.
  await laidOut();
}

/** Switches layers as the toolbars do, and waits for the engine's word. */
async function layers(change) {
  await page.evaluate((change) => window.__maats.bus.emit("layers:set", change), change);
  await until(async () => {
    const now = (await engineState()).layers;
    return Object.entries(change).every(([id, on]) => now[id] === on);
  }, `the layers did not become ${JSON.stringify(change)}`);
  await laidOut();
}

const setShipFilter = (filter) => page.evaluate((filter) => window.__maats.bus.emit("ship-filter:set", filter), filter);
const setPlaneFilter = (filter) => page.evaluate((filter) => window.__maats.bus.emit("plane-filter:set", filter), filter);

/** Makes made-up items ARRIVE at the engine now; gives their ids (as alerts.test.mjs). */
async function arrive(...kinds) {
  const answer = await page.evaluate(async (kinds) => {
    const reply = await fetch("/api/test/news", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ add: kinds }),
    });
    return { status: reply.status, body: await reply.json() };
  }, kinds);
  assert.equal(answer.status, 200, `POST /api/test/news answered ${answer.status}`);
  return answer.body.ids;
}

/** The side panel open or closed, by its own buttons. */
async function dock(open) {
  if ((await visible("#details")) === open) return;
  if (open) await page.click("#dock-handle");
  else {
    if (await visible("#newspanel-close")) await page.click("#newspanel-close");
    if (await visible("#details-stop")) await page.click("#details-stop");
  }
  await page.waitForSelector("#details", { state: open ? "visible" : "hidden" });
  await slidesSettled(page);
  await pointerAway();
  await laidOut();
  await laidOut();
}

/** Everything measured in one go: the unit, the boxes that show (null: not in sight), and what the slots say. */
const facts = () => page.evaluate((slotBoxes) => {
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
  const box = (selector) => {
    const node = document.querySelector(selector);
    if (!node || !node.checkVisibility()) return null;
    const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
    return width > 0 && height > 0 ? { left, top, right, bottom, width, height } : null;
  };
  return {
    rem, scale: rem / 13, window: { width: innerWidth, height: innerHeight },
    map: box("#map"), top: box("#strip-top"), bottom: box("#strip-bottom"), ribbon: box("#markets"), handle: box("#dock-handle"),
    notes: box("#slot-notes"), alert: box("#slot-alert"),
    slots: Object.fromEntries(slotBoxes.map((selector) => [selector, box(selector)])),
    notesHidden: document.getElementById("slot-notes").hidden, alertHidden: document.getElementById("slot-alert").hidden,
    line: document.getElementById("slot-alert").dataset.line, narrow: document.getElementById("slot-alert").dataset.narrow,
    probe: window.__maats.slots.alert(), said: window.__maats.slots.notes(),
  };
}, SLOT_BOXES);

/** Everything outside the map that shows and stands over it: the outermost box of each, by id. */
const overTheMap = () => page.evaluate(() => {
  const mapNode = document.getElementById("map");
  const map = mapNode.getBoundingClientRect();
  const over = (node) => {
    if (!node.checkVisibility({ visibilityProperty: true })) return false;
    const box = node.getBoundingClientRect();
    return box.width > 0 && box.height > 0
      && Math.min(box.right, map.right) - Math.max(box.left, map.left) > 1
      && Math.min(box.bottom, map.bottom) - Math.max(box.top, map.top) > 1;
  };
  const found = [];
  const walk = (parent) => {
    for (const node of parent.children) {
      if (node === mapNode || node.tagName === "SCRIPT" || node.tagName === "STYLE") continue;
      if (over(node)) found.push(`#${node.id || node.closest("[id]")?.id}`);
      // A box that keeps off the map may still hold one that hangs out over it (a list that opens upwards).
      else if (node.checkVisibility()) walk(node);
    }
  };
  walk(document.body);
  return found;
});

/** Every button, tab, switch, box and row in sight that is under 28 px (at the 13 px unit) high and on no list. */
const tooSmall = () => page.evaluate((lists) => {
  const allowed = lists.filter((entry) => typeof entry === "string" || window.innerHeight < entry.under)
    .map((entry) => (typeof entry === "string" ? entry : entry.selector));
  const scale = parseFloat(getComputedStyle(document.documentElement).fontSize) / 13;
  const found = [];
  const controls = 'button, [role="tab"], [role="switch"], [role="option"], [role="menuitem"], [role="checkbox"], [role="radio"],'
    + " input, select, textarea, a[href], summary";
  const seen = new Set();
  for (const control of document.querySelectorAll(controls)) {
    // A tick box or a radio button is pressed by its whole row.
    const node = control.matches('input[type="checkbox"], input[type="radio"]') ? control.closest("label") ?? control : control;
    if (seen.has(node) || node.closest("#map")) continue;
    seen.add(node);
    if (!node.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    const box = node.getBoundingClientRect();
    if (box.width === 0 || box.height === 0 || box.height >= 28 * scale - 0.5) continue;
    if (allowed.some((selector) => node.matches(selector))) continue;
    const name = node.id ? `#${node.id}` : `${node.tagName.toLowerCase()}.${[...node.classList].join(".")} in #${node.closest("[id]")?.id}`;
    found.push(`${name} (${Math.round(box.height * 10) / 10} px)`);
  }
  return found;
}, [...STILL_SMALL, ...SMALL_UNTIL_LATER]);

const near = (got, wanted, slack = 1) => Math.abs(got - wanted) <= slack;
const overlap = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

/**
 * What holds in every state: the slots are where the page says and inside the map, no two slot boxes overlap,
 * nothing stands over the map that is on no list, and nothing in sight is too small to press.
 */
async function sound(state) {
  await laidOut();
  const now = await facts();
  const said = `${state} at ${now.window.width} x ${now.window.height}`;
  // An empty slot has no box at all.
  assert.equal(now.alertHidden, now.probe.shows === null, `${said}: the Alert slot's "hidden" and what it shows disagree`);
  assert.equal(now.alert === null, now.alertHidden, `${said}: the Alert slot is hidden but has a box, or shows and has none`);
  assert.equal(now.notesHidden, now.said.now === null && now.said.chips === 0, `${said}: the Notes slot's "hidden" and what it holds disagree`);
  assert.equal(now.notes === null, now.notesHidden, `${said}: the Notes slot is hidden but has a box, or shows and has none`);
  if (now.alert) {
    const { probe, alert, map } = now;
    assert.ok(near(alert.left - map.left, probe.left) && near(alert.top - map.top, probe.top) && near(alert.width, probe.width),
      `${said}: the Alert slot stands at ${JSON.stringify(alert)}, the rule says ${JSON.stringify(probe)} from ${JSON.stringify(map)}`);
    assert.equal(now.line, probe.line);
    assert.equal(now.narrow, String(probe.twoLine));
    assert.ok(alert.left >= map.left && alert.right <= map.right + 0.5 && alert.top >= map.top, `${said}: the Alert slot leaves the map`);
    assert.ok(alert.width <= 468 * now.scale + 1, `${said}: the Alert slot is ${alert.width} px wide, over 468 at the unit`);
  }
  if (now.notes) {
    const { notes, map, rem } = now;
    assert.ok(near(notes.height, 2.2 * rem), `${said}: the Notes slot is ${notes.height} px high, not one line of ${2.2 * rem}`);
    assert.ok(notes.width <= 37.5 * rem + 1, `${said}: the Notes slot is ${notes.width} px wide, over ${37.5 * rem}`);
    assert.ok(near(notes.top - map.top, 0.6 * rem) && notes.left >= map.left + 0.6 * rem - 1 && notes.right <= map.right,
      `${said}: the Notes slot stands at ${JSON.stringify(notes)} in ${JSON.stringify(map)}`);
  }
  const shown = Object.entries(now.slots).filter(([, box]) => box !== null);
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      assert.ok(!overlap(shown[i][1], shown[j][1]),
        `${said}: ${shown[i][0]} ${JSON.stringify(shown[i][1])} overlaps ${shown[j][0]} ${JSON.stringify(shown[j][1])}`);
    }
  }
  for (const [one, other] of KEEP_CLEAR) {
    const boxes = await page.evaluate(([one, other]) => [one, other].map((selector) => {
      const node = document.querySelector(selector);
      if (!node || !node.checkVisibility({ visibilityProperty: true })) return null;
      const box = node.getBoundingClientRect();
      return box.width > 0 && box.height > 0 ? box.toJSON() : null;
    }), [one, other]);
    if (boxes[0] && boxes[1]) {
      assert.ok(!overlap(boxes[0], boxes[1]), `${said}: ${one} ${JSON.stringify(boxes[0])} lies on ${other} ${JSON.stringify(boxes[1])}`);
    }
  }
  const allowed = ["#slot-notes", "#slot-alert", ...ALWAYS_OVER_THE_MAP, ...STILL_OVER_THE_MAP, ...NEVER_COUNTED];
  assert.deepEqual((await overTheMap()).filter((id) => !allowed.includes(id)), [], `${said}: something stands over the map that is on no list`);
  assert.deepEqual(await tooSmall(), [], `${said}: under 28 px (at the unit) high, and not on the list of what may still be`);
  return now;
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of its own: the layers and filters set here stay out of the shared one.
  home = mkdtempSync(join(tmpdir(), "maats-layout-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, { width: SIZES[0][0], height: SIZES[0][1] }));
  await page.evaluate(() => document.fonts.ready);
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the bars are as high as the design says at five sizes; the start card stands in the Alert slot, and Esc in it closes it", async () => {
  try {
    for (const [width, height] of SIZES) {
      await resize(width, height);
      const now = await sound("the start");
      const said = `at ${width} x ${height} (unit ${now.rem} px)`;
      assert.ok(near(now.top.height, 2.9 * now.rem), `${said} the top bar is ${now.top.height} px high, not ${2.9 * now.rem}`);
      assert.ok(near(now.bottom.height, 2.5 * now.rem), `${said} the bottom bar is ${now.bottom.height} px high, not ${2.5 * now.rem}`);
      assert.equal(now.ribbon, null, `${said} the ribbon shows with Markets off`);
      assert.ok(near(now.top.top, 0) && near(now.bottom.bottom, height) && near(now.top.width, width) && near(now.bottom.width, width),
        `${said} the bars do not span the window: ${JSON.stringify([now.top, now.bottom])}`);
      assert.ok(near(now.map.top, now.top.bottom) && near(now.map.bottom, now.bottom.top), `${said} the map does not fill the room between the bars`);
      // Nothing on the map yet: the start card, alone, in the middle of the top line.
      assert.equal(now.probe.shows, "start-hint");
      assert.deepEqual(now.probe.waiting, []);
      assert.equal(now.probe.line, "top");
      assert.equal(now.notesHidden, true, `${said} the Notes slot shows with nothing to say`);
      assert.ok(near(now.alert.width, 468 * now.scale), `${said} the start card is ${now.alert.width} px wide`);
      assert.ok(near((now.alert.left + now.alert.right) / 2, (now.map.left + now.map.right) / 2, 1.5), `${said} the start card is off the middle`);
      assert.ok(near(now.alert.top - now.map.top, 8 * now.scale), `${said} the start card is ${now.alert.top - now.map.top} px under the map's top`);
      assert.ok(await visible("#start-hint"));
      await shot(page, FOLDER, `a-start-${width}x${height}`);
    }
    assert.equal(await text("#start-words"), "Nothing is on the map yet.");
    assert.deepEqual(await page.$$eval("#start-buttons button", (all) => all.map((one) => one.textContent.trim())),
      ["Show ships", "Show planes", "Show news", "Take the tour"]);

    // The ribbon, when Markets is on: 2.3rem, between the map and the bottom bar; the start card goes (a layer is on).
    await resize(...SIZES[0]);
    await layers({ markets: true });
    await page.waitForSelector("#markets", { state: "visible", timeout: 10000 });
    for (const [width, height] of SIZES) {
      await resize(width, height);
      const now = await sound("the ribbon on");
      const said = `at ${width} x ${height} (unit ${now.rem} px), with the ribbon,`;
      assert.ok(now.ribbon, `${said} the ribbon is not in sight`);
      assert.ok(near(now.ribbon.height, 2.3 * now.rem), `${said} the ribbon is ${now.ribbon.height} px high, not ${2.3 * now.rem}`);
      assert.ok(near(now.top.height, 2.9 * now.rem) && near(now.bottom.height, 2.5 * now.rem), `${said} a bar changed its height`);
      assert.ok(near(now.map.bottom, now.ribbon.top) && near(now.ribbon.bottom, now.bottom.top), `${said} the ribbon is not between the map and the bottom bar`);
      assert.equal(now.probe.shows, null, `${said} the start card stayed with a layer on`);
    }
    await shot(page, FOLDER, "a-ribbon-1000x560");
    await layers({ markets: false });
    await page.waitForSelector("#markets", { state: "hidden", timeout: 10000 });
    await resize(...SIZES[0]);
    await until(async () => (await facts()).probe.shows === "start-hint", "the start card did not come back with every layer off");

    // Esc while the keyboard is in the card closes it as its cross does (DESIGN.md 10.4); the keyboard goes to the map.
    await page.focus("#start-tour");
    await page.keyboard.press("Escape");
    await until(async () => (await facts()).probe.shows === null, "Esc in the start card did not close it", 3000);
    assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("maplibregl-canvas")), true,
      "the keyboard did not go to the map");
    assert.ok(!(await visible("#start-hint")));
    await sound("the start card closed");
    assert.deepEqual(errors, []);
    nothingLeftThisPc();
  } finally {
    if ((await engineState()).layers.markets) await layers({ markets: false });
    await resize(...SIZES[0]);
  }
});

test("b: with ships and planes on and nothing to say both slots are hidden: no box at all", async () => {
  try {
    await layers({ ships: true, planes: true });
    await until(async () => (await facts()).probe.shows === null, "the start card stayed with ships on");
    // Past any note the feeds had on their first answer.
    await until(async () => (await facts()).said.now === null, "a note never left", 12000);
    for (const [width, height] of [SIZES[0], SIZES[4]]) {
      await resize(width, height);
      const now = await sound("ships and planes on");
      assert.equal(now.alertHidden, true);
      assert.equal(now.notesHidden, true);
      assert.equal(now.alert, null);
      assert.equal(now.notes, null);
      assert.ok(!(await visible("#start-hint")), "the start card shows with ships on");
      await shot(page, FOLDER, `b-quiet-${width}x${height}`);
    }
    nothingLeftThisPc();
  } finally {
    await resize(...SIZES[0]);
  }
});

test("c: the Notes slot is one line: the filter chips, then a passing note that folds them into one short button", async () => {
  try {
    await layers({ ships: true, planes: true });
    await setShipFilter({ flag: { only: ["Finland"] } });
    await page.waitForSelector("#slot-notes #ship-filter-note", { state: "visible" });
    let now = await sound("one chip");
    assert.equal(now.said.chips, 1);
    assert.equal(now.said.folded, false);
    assert.equal(now.alertHidden, true, "a chip brought the Alert slot out");
    assert.match(await text("#ship-filter-note"), /^Filtered: [\d,]+ of [\d,]+ ships/);
    await shot(page, FOLDER, "c-one-chip", page.locator("#slot-notes"));

    await setPlaneFilter({ airline: { except: ["BRL"] } });
    await page.waitForSelector("#slot-notes #plane-filter-note", { state: "visible" });
    now = await sound("two chips");
    assert.equal(now.said.chips, 2);
    // Each chip keeps to its 18.5rem; its words and its Clear button are all in sight.
    const chips = await page.$$eval("#ship-filter-note, #plane-filter-note", (all) => all.map((chip) => {
      const box = chip.getBoundingClientRect();
      const button = chip.querySelector('[id$="-note-clear"]').getBoundingClientRect();
      return { width: box.width, top: box.top, inside: button.right <= box.right + 0.5 && button.left >= box.left };
    }));
    for (const chip of chips) {
      assert.ok(chip.width <= 18.5 * now.rem + 1, `a chip is ${chip.width} px wide`);
      assert.ok(chip.inside, "a chip's Clear button is pushed out of it");
    }
    assert.ok(near(chips[0].top, chips[1].top), "the two chips are not on one line");
    await shot(page, FOLDER, "c-two-chips", page.locator("#slot-notes"));

    // A feed has something to say (Cameras, at the world's zoom): its note shows, the chips fold.
    await layers({ cameras: true });
    await until(async () => (await facts()).said.now !== null, "the cameras' note did not show");
    now = await sound("a note and two chips");
    assert.equal(now.said.now.kind, "feed");
    assert.match(now.said.now.words, /Cameras\s+Zoom in to see cameras/);
    assert.equal(now.said.folded, true);
    assert.equal(await text("#slot-notes-folded"), "Filters on (2)");
    assert.ok(!(await visible("#ship-filter-note")) && !(await visible("#plane-filter-note")), "a chip shows beside the note");
    assert.ok(await page.isVisible('#source-notes p[data-source="cameras"]'), "the note's line is not in sight");
    await shot(page, FOLDER, "c-note-folds-chips", page.locator("#slot-notes"));
    await shot(page, FOLDER, "c-note-folds-chips-window");

    // Pressing "Filters on (2)" ends the note, and every note waiting: the chips are back. The line stays in
    // the page while its cause holds.
    await page.click("#slot-notes-folded");
    await until(async () => (await facts()).said.now === null, "the note stayed after its fold button was pressed", 3000);
    now = await sound("two chips again");
    assert.equal(now.said.folded, false);
    assert.deepEqual(now.said.waiting, [], "a note still waits after the chips were wanted back");
    assert.ok(await visible("#ship-filter-note") && await visible("#plane-filter-note"), "the chips did not come back");
    assert.equal(await page.locator('#source-notes p[data-source="cameras"]').count(), 1);
    assert.ok(!(await page.isVisible('#source-notes p[data-source="cameras"]')), "the note shows a second time");
    nothingLeftThisPc();
  } finally {
    await setShipFilter({});
    await setPlaneFilter({});
    if ((await engineState()).layers.cameras) await layers({ cameras: false });
    await pointerAway();
  }
});

/** The banner's cross can be pressed: nothing lies over its middle. */
const crossReachable = () => page.evaluate(() => {
  const cross = document.getElementById("alert-close");
  const box = cross.getBoundingClientRect();
  return cross.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
});

test("d: the Alert slot takes the top line beside the notes, the second line in a narrow map, keeps clear of the News handle, and is lifted over What's new", async () => {
  try {
    await layers({ news: true, ships: true, planes: true });
    await page.waitForSelector("#newspanel-list .news-row");
    await setShipFilter({ flag: { only: ["Finland"] } });
    await setPlaneFilter({ airline: { except: ["BRL"] } });
    await until(async () => (await facts()).said.chips === 2, "the two chips did not come");
    await dock(false);
    // What is there when the layer goes on raises no banner; one that ARRIVES does.
    if (!(await visible("#alerts"))) {
      const [id] = await arrive("serious");
      await until(() => visible("#alerts"), "the banner did not show");
      assert.equal(await attr("#alert-open", "data-news"), id);
      await sleep(3400);   // its flash is over
    }
    await pointerAway();

    // 1366 wide, the side panel closed, two chips: the free span right of the notes holds it, on the top line,
    // clear of the News handle at the map's top right.
    let now = await sound("a banner with two chips");
    assert.equal(now.probe.shows, "alerts");
    assert.equal(now.probe.line, "top");
    assert.equal(now.probe.twoLine, false);
    assert.ok(now.handle, "the News handle is not in sight with News on and the side panel closed");
    assert.ok(now.alert.left >= now.notes.right + 8 * now.scale - 1, "the banner does not keep its gap from the notes");
    assert.ok(now.alert.right <= now.handle.left - 8 * now.scale + 0.5, "the banner does not keep its gap from the News handle");
    assert.ok(near(now.alert.top - now.map.top, 8 * now.scale), "the banner is not on the top line");
    assert.ok(near(now.alert.width, 468 * now.scale), `the banner is ${now.alert.width} px wide`);
    // Centred in what is free: as far from the notes as from the handle (with its gap).
    const handleReserve = Math.ceil(now.handle.width + 8 * now.scale);
    assert.ok(near(now.alert.left - (now.notes.right + 8 * now.scale), now.map.right - handleReserve - 8 * now.scale - now.alert.right, 2),
      `the banner is not in the middle of the free span: ${JSON.stringify([now.notes, now.alert, now.handle, now.map])}`);
    const head = await page.locator("#alerts .alert-head").boundingBox();
    assert.ok(near(head.height + 2, 3.4 * now.rem, 1.5), `the banner is ${head.height + 2} px high, not one line of ${3.4 * now.rem}`);
    await shot(page, FOLDER, "d-banner-top-line");

    // 1000 x 600 with the side panel open: the map is 545 px, the chips leave no room: the second line.
    await resize(...SIZES[3]);
    await dock(true);
    now = await sound("a banner with two chips in a narrow map");
    assert.ok(now.map.width < 560, `the map is ${now.map.width} px wide beside the open panel`);
    assert.equal(now.probe.line, "second");
    assert.ok(now.alert.top >= now.notes.bottom - 0.5, "the banner on the second line touches the notes");
    assert.ok(near(now.alert.top - now.map.top, (8 + 36) * now.scale), `the banner is ${now.alert.top - now.map.top} px under the map's top`);
    assert.ok(near((now.alert.left + now.alert.right) / 2, (now.map.left + now.map.right) / 2, 1.5), "the banner is off the middle of the narrow map");
    await shot(page, FOLDER, "d-banner-second-line");

    // 1000 x 560, News on, the side panel closed (the News handle at the map's top right), one chip, a banner:
    // the banner never lies on the handle (until R3a moves the handle into the rail).
    await resize(...SIZES[4]);
    await dock(false);
    await setPlaneFilter({});
    await until(async () => (await facts()).said.chips === 1, "the plane filter's chip stayed");
    await pointerAway();
    await laidOut();
    now = await sound("a banner, one chip and the News handle at 1000 x 560");
    assert.ok(now.handle, "the News handle is not in sight with the side panel closed");
    assert.ok(now.alert && now.notes, "the banner or the chip is not in sight");
    assert.ok(!overlap(now.alert, now.handle), `the banner ${JSON.stringify(now.alert)} lies on the News handle ${JSON.stringify(now.handle)}`);
    if (now.probe.line === "top") {
      assert.ok(now.alert.right <= now.handle.left - 8 * now.scale + 0.5, `the banner (to ${now.alert.right}) runs up to the handle (from ${now.handle.left})`);
    } else {
      assert.ok(now.alert.top >= now.handle.bottom, `the banner on the second line (from ${now.alert.top}) is not below the handle (to ${now.handle.bottom})`);
    }
    assert.ok(await crossReachable(), "something covers the banner's cross");
    await page.hover("#dock-handle");
    assert.ok(await page.evaluate(() => {
      const handle = document.getElementById("dock-handle");
      const box = handle.getBoundingClientRect();
      return handle.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), "something covers the News handle");
    await pointerAway();
    await shot(page, FOLDER, "d-banner-beside-handle-1000x560");

    // What's new (opened from Settings > About) stands in the middle of the window: a banner is lifted over it,
    // so that news which arrives while it is open is not hidden behind it.
    await resize(...SIZES[0]);
    await page.click("#settings-open");
    await page.waitForSelector("#settings-panel", { state: "visible" });
    const firstTab = await page.getAttribute('#settings-panel [role="tab"][aria-selected="true"]', "id");
    await page.click("#settings-tab-about");
    await page.click("#settings-whats-new");
    await page.waitForSelector("#whats-new", { state: "visible" });
    await slidesSettled(page);
    const lifted = await page.evaluate(() => {
      const level = (id) => Number(getComputedStyle(document.getElementById(id)).zIndex);
      return { slot: level("slot-alert"), panel: level("whats-new") };
    });
    assert.ok(lifted.slot > lifted.panel, `the banner (level ${lifted.slot}) is not over What's new (level ${lifted.panel})`);
    assert.ok(await crossReachable(), "What's new covers the banner's cross");
    await shot(page, FOLDER, "d-banner-over-whats-new");
    await page.click("#whats-new-done");
    await page.waitForSelector("#whats-new", { state: "hidden" });
    await slidesSettled(page);
    if (!(await visible("#settings-panel"))) await page.click("#settings-open");
    await page.click(`#${firstTab}`);
    await page.click("#settings-close");
    await page.waitForSelector("#settings-panel", { state: "hidden" });
    await slidesSettled(page);
    await pointerAway();
    now = await sound("a banner with one chip, What's new and Settings closed again");
    assert.equal(now.probe.line, "top");
    nothingLeftThisPc();
  } finally {
    if (await page.isVisible("#whats-new")) {
      await page.click("#whats-new-done");
      await page.waitForSelector("#whats-new", { state: "hidden" });
    }
    if (await page.isVisible("#settings-panel")) {
      await page.click("#settings-close");
      await page.waitForSelector("#settings-panel", { state: "hidden" });
    }
    await slidesSettled(page);
    await setShipFilter({});
    await setPlaneFilter({});
    await resize(...SIZES[0]);
  }
});

test("e: \"Look for news in this area\" stands under the banner; without one, on the second line where the notes reach the middle", async () => {
  try {
    await layers({ news: true });
    // 1000 wide, the side panel open, zoomed in (the button shows from zoom 4), a banner up.
    await resize(...SIZES[3]);
    if (!(await visible("#alerts"))) {
      await arrive("serious");
      await until(() => visible("#alerts"), "the banner did not show");
      await sleep(3400);   // its flash is over
    }
    await dock(true);
    await goTo(page, 12, 54, 5);
    await pointerAway();
    await until(() => visible("#area-news"), "the button did not show at zoom 5");
    let now = await sound("a banner and the area button");
    let button = now.slots["#area-news"];
    assert.ok(near(button.top, now.alert.bottom + 8 * now.scale, 1.5), `the button (top ${button.top}) is not under the banner (bottom ${now.alert.bottom})`);
    assert.ok(near((button.left + button.right) / 2, (now.map.left + now.map.right) / 2, 1.5), "the button is off the middle");
    await shot(page, FOLDER, "e-area-news-under-banner");

    // The banner dismissed; a new note (the cameras have another thing to say at this zoom) on show.
    await page.click("#alert-close");
    await until(async () => (await facts()).alertHidden, "the Alert slot stayed after its banner was dismissed");
    await layers({ cameras: false });
    await layers({ cameras: true });
    await until(async () => (await facts()).said.now !== null, "the cameras' note did not show");
    now = await sound("a note and the area button in a narrow map");
    assert.match(now.said.now.words, /Cameras\s+Only the live streams out here/);
    button = now.slots["#area-news"];
    assert.ok(button, "the button is not in sight");
    assert.ok(now.notes.right > button.left, "the note does not reach the button's place: this state proves nothing");
    assert.ok(near(button.top - now.map.top, (8 + 36) * now.scale, 1.5), `the button is ${button.top - now.map.top} px under the map's top, not on the second line`);
    assert.ok(button.top >= now.notes.bottom - 0.5);
    await shot(page, FOLDER, "e-area-news-second-line");

    // The note read: the Notes slot is gone and the button takes the top line.
    await until(async () => (await facts()).said.now === null, "the note never left", 12000);
    await until(async () => (await facts()).notesHidden, "the Notes slot stayed with nothing in it");
    await until(async () => near((await facts()).slots["#area-news"].top - (await facts()).map.top, 8 * (await facts()).scale, 1.5),
      async () => `the button stayed low: ${JSON.stringify((await facts()).slots["#area-news"])}`, 3000);
    await sound("the area button alone");
    await shot(page, FOLDER, "e-area-news-top-line");
    nothingLeftThisPc();
  } finally {
    if ((await engineState()).layers.cameras) await layers({ cameras: false });
    await goTo(page, 10, 25, 1.6);
    await dock(false);
    await resize(...SIZES[0]);
  }
});

test("f: in the Moon close-up its bar has the Alert slot, at the top middle, and says how to get back", async () => {
  const moon = () => page.evaluate(() => window.__maats.moon());
  try {
    await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
    await page.click("#globe-toggle");
    await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "globe", "the globe did not come");
    await pointerAway();
    await mapSettled(page);
    await page.waitForFunction(() => window.__maats.moon().texture !== "none" && window.__maats.moon().relief, null, { timeout: 20000 });
    // The Moon at rest in front of the earth, off the middle; then a click on it.
    const { lon, lat } = await moon();
    await goTo(page, lon - 6, lat + 3, 1.6);
    await pointerAway();
    await until(async () => (await moon()).opacity === (await moon()).target, async () => `the Moon did not settle: ${JSON.stringify(await moon())}`, 5000);
    const seen = await moon();
    assert.equal(seen.inFront, true, JSON.stringify(seen));
    const box = await page.locator("#map").boundingBox();
    await page.mouse.click(box.x + seen.x, box.y + seen.y);
    await until(async () => (await moon()).mode === "inspect", "the close-up did not open", 3000);
    await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
    await pointerAway();

    const now = await sound("the Moon close-up");
    assert.equal(now.probe.shows, "moon-note");
    assert.equal(now.probe.line, "top");
    // In the middle of the top line, less the News handle at its right end while it shows (News is on from test d).
    const reserve = now.handle ? Math.ceil(now.handle.width + 8 * now.scale) : 0;
    assert.ok(near((now.alert.left + now.alert.right) / 2, (now.map.left + now.map.right - reserve) / 2, 1.5),
      `the Moon bar is off the middle: ${JSON.stringify([now.alert, now.handle, now.map])}`);
    assert.ok(near(now.alert.top - now.map.top, 8 * now.scale));
    assert.match(await text("#moon-note-words"), /Drag to turn · Scroll to zoom$/);
    assert.equal(await text("#moon-back"), "Back to Earth");
    assert.equal(await page.locator("#moon-note kbd").count(), 0, "the Moon bar prints a key");
    assert.ok(!(await visible("#map-center")), "the Center button shows in the close-up");
    await shot(page, FOLDER, "f-moon");

    await page.click("#moon-back");
    await until(async () => (await moon()).mode === "sky", "the close-up did not close", 3000);
    await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
    await until(async () => (await facts()).alertHidden, "the Moon bar stayed after the way back");
    await sound("back from the Moon");
    assert.deepEqual(errors, []);
    nothingLeftThisPc();
  } finally {
    if ((await moon()).mode === "inspect" && await page.isVisible("#moon-back")) {
      await page.click("#moon-back");
      await until(async () => (await moon()).mode !== "inspect", "the close-up did not close", 3000);
    }
    if ((await attr("#globe-toggle", "aria-pressed")) === "true") await page.click("#globe-toggle");
  }
});

/** Every part of a bar in sight: its box, and whether it stays inside the bar and clear of the others. */
const barParts = (selector) => page.evaluate((selector) => {
  const bar = document.querySelector(selector);
  const outer = bar.getBoundingClientRect();
  // (What is said to screen readers only stands out of the flow, one pixel square: not a part.)
  const parts = [...bar.children].filter((node) => node.checkVisibility({ visibilityProperty: true })
    && getComputedStyle(node).position !== "absolute")
    .map((node) => {
      const { left, right, top, bottom, width, height } = node.getBoundingClientRect();
      return { id: node.id || node.className, left, right, top, bottom, width, height };
    }).filter((part) => part.width > 0 && part.height > 0);
  return { bar: { left: outer.left, right: outer.right, top: outer.top, bottom: outer.bottom },
    over: bar.scrollWidth - bar.clientWidth, parts };
}, selector);

test("g: the top and bottom bars hold everything at every width; the find box is always open; Feeds and the camera sources stand side by side", async () => {
  const widths = [1000, 1279, 1280, 1366, 1600, 1920];
  try {
    await layers({ ships: true, planes: true, weather: true });
    await page.waitForSelector("#weather-temp", { state: "visible" });
    await until(async () => (await text("#weather-temp")) !== "–", "the weather readout never filled", 20000);
    for (const width of widths) {
      await resize(width, 768);
      const now = await sound("Weather on");
      const said = `at ${width} x 768`;
      for (const selector of ["#strip-top", "#strip-bottom"]) {
        const { bar, over, parts } = await barParts(selector);
        assert.ok(over <= 1, `${said}: ${selector} overflows by ${over} px: ${JSON.stringify(parts.map((part) => [part.id, Math.round(part.width)]))}`);
        for (const part of parts) {
          assert.ok(part.left >= bar.left - 0.5 && part.right <= bar.right + 0.5 && part.top >= bar.top - 0.5 && part.bottom <= bar.bottom + 0.5,
            `${said}: ${part.id} is pushed out of ${selector}: ${JSON.stringify([part, bar])}`);
        }
        for (let i = 0; i < parts.length; i++) {
          for (let j = i + 1; j < parts.length; j++) {
            assert.ok(!overlap(parts[i], parts[j]), `${said}: ${parts[i].id} overlaps ${parts[j].id} in ${selector}`);
          }
        }
      }
      // The order of the top bar: the name, the find box, Ships, Planes, the weather, the clocks.
      const order = await page.$$eval("#strip-top > *", (all) => all.filter((node) => node.checkVisibility())
        .map((node) => node.id || node.dataset.layer || node.className));
      assert.deepEqual(order, ["wordmark", "search", "ships", "planes", "weather", "clock"], `${said}: the top bar's order`);
      // The find box is always open; its list and its status line only while the list is open.
      assert.ok(await page.isVisible("#search-box") && await page.isVisible("#search-input"), `${said}: the find box is not in sight`);
      assert.ok(!(await page.isVisible("#search-status")) && !(await page.isVisible("#search-results")),
        `${said}: the find list or its status line shows while closed`);
      const field = await page.locator("#search-box").boundingBox();
      assert.ok(near(field.height, 2.5 * now.rem), `${said}: the find box is ${field.height} px high, not ${2.5 * now.rem}`);
      // The compact form under 1280: one count per layer, two clocks; the full form from 1280: two counts, three.
      const compact = width < 1280;
      assert.equal(await page.isVisible('output[data-count="shipsInView"]'), !compact, `${said}: the second count`);
      if (await page.evaluate(() => document.getElementById("clock-centre").dataset.zone)) {
        assert.equal(await page.isVisible("#clock-centre-time"), !compact, `${said}: the third clock`);
      }
      // "at centre" stays at every width.
      if (await page.evaluate(() => document.getElementById("weather").classList.contains("is-centre"))) {
        assert.ok(await page.isVisible("#weather-scope"), `${said}: "at centre" is not in sight`);
      }
      // Feeds at the left end of the bottom bar, as tall as the bar.
      const feeds = await page.locator("#feeds").boundingBox();
      assert.ok(near(feeds.x, 0) && near(feeds.height, 2.5 * now.rem, 1.5), `${said}: Feeds stands at ${JSON.stringify(feeds)}`);
      if ([1000, 1366, 1920].includes(width)) await shot(page, FOLDER, `g-bars-${width}x768`);
    }

    // The find list opens with the keyboard in the box, and one Esc closes it, keeping the text.
    await resize(...SIZES[0]);
    await page.click("#search-input");
    await page.keyboard.type("zz");
    await page.waitForSelector("#search-status", { state: "visible" });
    assert.equal(await attr("#search", "data-open"), "true");
    assert.ok(await page.isVisible("#search-close"), "the cross is not there with text in the box");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#search-status", { state: "hidden" });
    assert.equal(await page.inputValue("#search-input"), "zz", "Esc emptied the box");
    // The cross empties the box and leaves the keyboard in it.
    await page.click("#search-close");
    assert.equal(await page.inputValue("#search-input"), "");
    assert.equal(await page.evaluate(() => document.activeElement?.id), "search-input");
    assert.ok(!(await page.isVisible("#search-close")), "the cross stays with the box empty");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#search-status", { state: "hidden" });

    // The Feeds pop-up, and the camera sources' list opened from it, side by side at 1366 x 768.
    await page.click("#feeds");
    await slidesSettled(page);
    await page.click('#sources li[data-source="cameras"]');
    await page.waitForSelector("#camera-sources", { state: "visible" });
    await slidesSettled(page);
    await pointerAway();
    const now = await sound("Feeds and the camera sources open");
    const popup = await page.locator("#feeds-popup").boundingBox();
    const list = await page.locator("#camera-sources").boundingBox();
    assert.ok(!overlap({ ...popup, right: popup.x + popup.width, bottom: popup.y + popup.height, left: popup.x, top: popup.y },
      { left: list.x, top: list.y, right: list.x + list.width, bottom: list.y + list.height }),
      `the camera sources lie on the pop-up: ${JSON.stringify([popup, list])}`);
    assert.ok(near(list.x, popup.x + popup.width, 1), "the camera sources do not stand right beside the pop-up");
    assert.ok(near(popup.y + popup.height, now.bottom.top) && near(list.y + list.height, now.bottom.top),
      "the pop-up and the list do not stand on the bottom bar");
    await shot(page, FOLDER, "g-feeds-and-sources");
    // One Esc closes the list, the next the pop-up.
    await page.keyboard.press("Escape");
    await page.waitForSelector("#camera-sources", { state: "hidden" });
    assert.ok(await page.isVisible("#feeds-popup"), "one Esc closed the pop-up as well");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#feeds-popup", { state: "hidden" });
    await sound("Feeds closed");
    // Credits open: its cross and its links are big enough to press too (it is never counted as over the map).
    await page.click("#credits-button");
    await page.waitForSelector("#credits-panel", { state: "visible" });
    await slidesSettled(page);
    await pointerAway();
    await sound("Credits open");
    await page.click("#credits-close");
    await page.waitForSelector("#credits-panel", { state: "hidden" });
    await slidesSettled(page);
    assert.deepEqual(errors, []);
    nothingLeftThisPc();
  } finally {
    if (await page.isVisible("#camera-sources")) await page.keyboard.press("Escape");
    if (await page.isVisible("#feeds-popup")) await page.click("#feeds-close");
    await slidesSettled(page);
    await layers({ weather: false });
    await resize(...SIZES[0]);
  }
});

test("h: the tracking strip stands over the top of the open side panel; Stop and the card's cross keep their places", async () => {
  /** The strip, the panel, Stop, Center and the cross, where they stand (null: not in sight). */
  const boxes = () => page.evaluate(() => {
    const box = (selector) => {
      const node = document.querySelector(selector);
      if (!node || !node.checkVisibility()) return null;
      const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    return {
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize), strip: box("#tracking"), details: box("#details"),
      stop: box("#details-stop"), center: box("#map-center"), cross: box("#dock-close"), now: window.__maats.tracking.now(),
    };
  });
  /** The strip at the panel's top, as wide as the panel and 4.92rem high; Stop and Center on its second line. */
  const stripSound = async (state) => {
    await laidOut();
    const now = await boxes();
    const said = `${state} at ${page.viewportSize().width} x ${page.viewportSize().height}`;
    assert.ok(now.strip && now.details, `${said}: the strip or the panel is not in sight`);
    assert.ok(near(now.strip.top, now.details.top) && near(now.strip.left, now.details.left) && near(now.strip.width, now.details.width)
      && near(now.strip.width, 23 * now.rem) && near(now.strip.height, 4.92 * now.rem),
      `${said}: the strip stands at ${JSON.stringify(now.strip)} over the panel at ${JSON.stringify(now.details)}`);
    for (const name of ["stop", "center"]) {
      const button = now[name];
      if (!button) continue;
      assert.ok(button.left >= now.strip.left && button.right <= now.strip.right + 0.5 && button.top >= now.strip.top + 1.7 * now.rem
        && button.bottom <= now.strip.bottom + 0.5 && button.height >= 2.5 * now.rem - 0.5,
        `${said}: ${name} is not on the strip's second line: ${JSON.stringify([button, now.strip])}`);
    }
    if (now.cross) {
      assert.ok(near(now.cross.top, now.strip.bottom + (3.4 - 2.5) / 2 * now.rem, 1.5) && now.cross.right <= now.details.right
        && now.details.right - now.cross.right < 1 * now.rem && near(now.cross.height, 2.5 * now.rem),
        `${said}: the cross is not at the right of the head row under the strip: ${JSON.stringify([now.cross, now.strip])}`);
    }
    await sound(state);
    return now;
  };
  const engineSettings = async () => (await engineState()).settings;
  const outlines = async (on) => {
    if ((await engineSettings()).countries === on) return;
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("y");
    await until(async () => (await engineSettings()).countries === on, `Country outlines did not go ${on ? "on" : "off"}`);
  };
  const country = (chosen) => page.evaluate((chosen) => window.__maats.bus.emit("country:select", chosen), chosen);
  const formIs = (form) => page.waitForFunction((form) => document.getElementById("details").dataset.form === form, form);
  const pilot = "s:200000003";
  try {
    await layers({ ships: true, planes: false, news: false });
    await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
    // The panel closed: no strip at all.
    assert.ok(!(await visible("#tracking")), "the strip shows with the side panel closed");
    await outlines(true);
    for (const size of [SIZES[0], SIZES[2], SIZES[4]]) {
      await resize(...size);
      // Nothing tracked, a country's card: "Nothing tracked", no Stop, the cross.
      await country({ key: "FJ", cc: "FJ", name: "Fiji" });
      await formIs("country");
      await page.waitForSelector("#tracking", { state: "visible" });
      await slidesSettled(page);
      const none = await stripSound("nothing tracked, a country's card");
      assert.equal(none.now.state, "none");
      assert.ok(!none.stop && none.cross, "Stop shows with nothing tracked, or the cross does not on a country's card");
      if (size === SIZES[0]) await shot(page, FOLDER, "h-nothing-tracked-country");
      await country(null);
      await page.waitForSelector("#details", { state: "hidden" });
      await slidesSettled(page);

      // Tracked and followed: the ship's own card, Stop, no cross.
      await page.evaluate((id) => {
        const { map, fleet, bus } = window.__maats;
        map.jumpTo({ center: fleet.positionOf(id), zoom: 8, bearing: 0, pitch: 0 });
        bus.emit("fleet:select", { id });
      }, pilot);
      await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 5000 });
      await page.waitForSelector("#tracking", { state: "visible" });
      await slidesSettled(page);
      await pointerAway();
      const followed = await stripSound("tracked and followed");
      assert.ok(followed.stop && !followed.center && !followed.cross, `followed: ${JSON.stringify(followed.now)}`);
      await shot(page, FOLDER, `h-tracked-${size[0]}x${size[1]}`);

      // Let go by a drag: Center beside Stop, which has not moved.
      const map = await page.locator("#map").boundingBox();
      await page.mouse.move(map.x + map.width * 0.3, map.y + map.height * 0.7);
      await page.mouse.down();
      await page.mouse.move(map.x + map.width * 0.3 + 180, map.y + map.height * 0.7 - 50, { steps: 8 });
      await sleep(300);
      await page.mouse.up();
      await page.waitForSelector("#map-center", { state: "visible" });
      await pointerAway();
      const free = await stripSound("tracked, not followed");
      assert.ok(free.stop && free.center, `not followed: ${JSON.stringify(free.now)}`);
      assert.deepEqual(free.stop, followed.stop, "Stop moved when Center came");

      // A country's card over the ship's: the cross, at the same place as with nothing tracked; Stop has not moved.
      await country({ key: "FJ", cc: "FJ", name: "Fiji" });
      await formIs("country");
      await slidesSettled(page);
      const over = await stripSound("tracked, a country's card on top");
      assert.ok(over.stop && over.cross, `a card on top: ${JSON.stringify(over.now)}`);
      assert.deepEqual(over.stop, followed.stop, "Stop moved under another card");
      assert.deepEqual(over.cross, none.cross, "the cross is not where it was with nothing tracked");
      if (size === SIZES[0]) await shot(page, FOLDER, "h-tracked-country");
      await page.click("#dock-close");
      await formIs("object");
      assert.equal(await page.evaluate(() => window.__maats.fleet.selectedId), pilot, "the cross stopped the tracking");
      await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
      await page.waitForSelector("#details", { state: "hidden" });
      await slidesSettled(page);
      assert.ok(!(await visible("#tracking")), "the strip stayed after the panel closed");
    }
    assert.deepEqual(errors, []);
    nothingLeftThisPc();
  } finally {
    await country(null);
    await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
    await slidesSettled(page);
    await outlines(false);
    await resize(...SIZES[0]);
  }
});

test("i: the map's buttons, the scale and the place bar at the bottom: clear of the weather card, From satellites and the race note", async () => {
  /** The boxes at the bottom of the map (null: not in sight). */
  const bottom = () => page.evaluate(() => {
    const box = (selector) => {
      const node = document.querySelector(selector);
      if (!node || !node.checkVisibility({ visibilityProperty: true })) return null;
      const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
      return width > 0 && height > 0 ? { left, top, right, bottom, width, height } : null;
    };
    return {
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize), map: box("#map"), controls: box("#map-controls"),
      zoomIn: box("#zoom-in"), scale: box("#scale"), bar: box("#place-bar"), wxcard: box("#wxcard"), space: box("#space-body"),
      spaceCard: box("#space"), races: box("#races-note"), above: document.getElementById("place-bar").dataset.above,
    };
  });
  const engineAsk = (method, path, body) => page.evaluate(async ([method, path, body]) => {
    const reply = await fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return reply.status;
  }, [method, path, body]);
  const pick = () => page.evaluate(() => {
    const { map, bus } = window.__maats;
    const middle = map.getCenter();
    bus.emit("place:picked", { lat: middle.lat, lon: middle.lng, country: null, lists: true });
  });
  const check = async (state) => {
    await laidOut();
    await laidOut();
    const now = await bottom();
    const said = `${state} at ${page.viewportSize().width} x ${page.viewportSize().height}`;
    const { map, controls, zoomIn, scale, bar, rem } = now;
    assert.ok(controls && zoomIn && scale && bar, `${said}: the controls, the scale or the bar are not in sight: ${JSON.stringify(now)}`);
    // The buttons: 3.4 x 2.8rem (44 x 36 at the 13 px unit), in a column 8 px from the map's bottom right corner.
    assert.ok(near(zoomIn.width, 3.4 * rem) && near(zoomIn.height, 2.8 * rem), `${said}: Zoom in is ${zoomIn.width} x ${zoomIn.height}`);
    assert.ok(near(map.right - controls.right, 8) && near(map.bottom - controls.bottom, 8), `${said}: the controls stand at ${JSON.stringify(controls)}`);
    assert.ok(scale.right <= controls.left - 7.5 && near(map.bottom - scale.bottom, 8), `${said}: the scale stands at ${JSON.stringify(scale)}`);
    // The bar: inside the map, clear of the controls, the scale and the weather card.
    assert.ok(bar.left >= map.left + 7.5 && bar.right <= map.right && bar.bottom <= map.bottom, `${said}: the bar leaves the map: ${JSON.stringify(bar)}`);
    for (const [name, other] of [["the controls", controls], ["the scale", scale], ["the weather card", now.wxcard],
      ["From satellites", now.space], ["the race note", now.races]]) {
      if (other) assert.ok(!overlap(bar, other), `${said}: the place bar ${JSON.stringify(bar)} overlaps ${name} ${JSON.stringify(other)}`);
    }
    // From satellites and the race note stand left of the controls and above the scale (until R3a).
    for (const [name, card] of [["From satellites", now.spaceCard], ["the race note", now.races]]) {
      if (!card) continue;
      assert.ok(!overlap(card, controls) && !overlap(card, scale), `${said}: ${name} ${JSON.stringify(card)} overlaps the controls or the scale`);
    }
    if (now.races && now.wxcard) assert.ok(!overlap(now.races, now.wxcard), `${said}: the race note lies under the weather card`);
    await sound(state);
    return now;
  };
  try {
    await layers({ temperature: true, races: true, news: true });
    assert.equal(await engineAsk("POST", "/api/test/races", { empty: true }), 200);
    await page.waitForSelector("#wxcard", { state: "visible" });
    await page.waitForSelector("#races-note:not([hidden])", { timeout: 15000 });
    await goTo(page, 10, 25, 2.5);
    await pick();
    await page.waitForSelector("#place-bar", { state: "visible" });
    // At 1366 x 768 with the panel closed (News opens it: closed by its cross), then open: beside the weather card.
    await resize(...SIZES[0]);
    await dock(false);
    let now = await check("Weather on, the race note, a place");
    assert.equal(now.above, "false", `at 1366 the bar should stand beside the weather card: ${JSON.stringify(now)}`);
    assert.ok(now.bar.left >= now.wxcard.right + 7.5, "the bar is not right of the weather card");
    await shot(page, FOLDER, "i-bottom-1366x768");
    // From satellites open over the bottom right.
    await page.click("#space-button");
    await page.waitForSelector("#space-body", { state: "visible" });
    await pointerAway();
    now = await check("Weather on, From satellites open, a place");
    await shot(page, FOLDER, "i-bottom-space-1366x768");
    await page.click("#space-fold");
    await page.waitForSelector("#space-body", { state: "hidden" });
    // The panel open: beside the card, or above it where the race note leaves too little room.
    await dock(true);
    now = await check("Weather on, the panel open, a place");
    // At 1000 x 560 with the panel open there is no room beside the card: the bar stands above it.
    await resize(...SIZES[4]);
    await dock(true);
    now = await check("Weather on, the panel open, a place");
    assert.equal(now.above, "true", "at 1000 x 560 with the panel open the bar should stand above the weather card");
    assert.ok(now.bar.bottom <= now.wxcard.top - 7.5, `the bar ${JSON.stringify(now.bar)} is not above the card ${JSON.stringify(now.wxcard)}`);
    await shot(page, FOLDER, "i-bottom-1000x560");
    await page.click("#space-button");
    await page.waitForSelector("#space-body", { state: "visible" });
    await pointerAway();
    await check("Weather on, the panel open, From satellites open, a place");
    await shot(page, FOLDER, "i-bottom-space-1000x560");
    await page.click("#space-fold");
    await page.waitForSelector("#space-body", { state: "hidden" });
    await dock(false);
    await check("Weather on, the panel closed, a place");
    // Nothing at the bottom left: the bar is as wide as it may be, and still keeps clear of the scale.
    // (The made-up races back first: the engine takes that only while Races is on.)
    assert.equal(await engineAsk("POST", "/api/test/races", { empty: false }), 200);
    await layers({ temperature: false, races: false });
    await page.waitForSelector("#wxcard", { state: "hidden" });
    for (const [size, open] of [[SIZES[3], false], [SIZES[3], true], [SIZES[0], true], [SIZES[0], false]]) {
      await resize(...size);
      await dock(open);
      await check(`Weather off, the panel ${open ? "open" : "closed"}, a place`);
    }
    assert.deepEqual(errors, []);
    nothingLeftThisPc();
  } finally {
    if (await page.isVisible("#space-body")) await page.click("#space-fold");
    await page.evaluate(() => window.__maats.bus.emit("place:picked", null));
    if ((await engineState()).layers.races) await engineAsk("POST", "/api/test/races", { empty: false });
    await layers({ temperature: false, races: false, news: false });
    await dock(false);
    await resize(...SIZES[0]);
  }
});

/** Every key printed on a button, and every title or name that still says "(Esc" (none may: the keys still work). */
const keysPrinted = () => page.evaluate(() => {
  const found = [];
  for (const kbd of document.querySelectorAll("button kbd, [role=\"button\"] kbd, [role=\"menuitem\"] kbd, a kbd")) {
    found.push(`a key printed in ${kbd.closest("[id]")?.id ?? kbd.parentElement?.tagName}: ${kbd.textContent}`);
  }
  for (const node of document.querySelectorAll("[title], [aria-label]")) {
    for (const name of ["title", "aria-label"]) {
      const words = node.getAttribute(name) ?? "";
      if (/\(Esc/.test(words)) found.push(`#${node.id || node.closest("[id]")?.id}'s ${name}: ${words}`);
    }
  }
  return found;
});

test("j: ten states at two sizes: no two slot boxes overlap, nothing on no list over the map, nothing too small, no key printed", async () => {
  const moon = () => page.evaluate(() => window.__maats.moon());
  const pilot = "s:200000003";
  /** Every rule of the new look, at 1366 x 768 and at 1000 x 560; the shots at 1366 x 768. */
  const check = async (state, name) => {
    for (const size of [SIZES[0], SIZES[4]]) {
      await resize(...size);
      await sound(state);
      assert.deepEqual(await keysPrinted(), [], `${state}: a key is printed`);
    }
    await resize(...SIZES[0]);
    await shot(page, FOLDER, `j-${name}`);
  };
  try {
    // 1. The start: nothing on.
    await layers({ ships: false, planes: false, news: false, cameras: false, weather: false, markets: false, races: false, hazards: false });
    await goTo(page, 10, 25, 1.6);
    await check("nothing on", "1-start");
    // 2. Ships and planes on.
    await layers({ ships: true, planes: true });
    await page.waitForFunction(() => window.__maats.fleet.size().ships > 2900, null, { timeout: 20000 });
    await check("ships and planes on", "2-ships-planes");
    // 3. A chip and a note (the cameras', at the world's zoom).
    await setShipFilter({ flag: { only: ["Finland"] } });
    await layers({ cameras: true });
    await until(async () => (await facts()).said.now !== null, "the cameras' note did not show");
    await check("a chip and a note", "3-chip-note");
    // The same with the Travel advice panel open at the top right: the notes end left of it, and it ends above
    // the map's own buttons.
    await layers({ advisories: true });
    await page.waitForSelector("#advisories", { state: "visible" });
    await slidesSettled(page);
    await until(async () => (await facts()).said.now !== null, "the cameras' note went");
    await check("a chip and a note beside Travel advice", "3b-advice");
    await layers({ advisories: false });
    // The ship filter open: its cross's name is written by the script (ui/filters.ts), with no "(Esc)" either.
    await page.click("#ship-filter-open");
    await page.waitForSelector("#ship-filter", { state: "visible" });
    await slidesSettled(page);
    await pointerAway();
    assert.deepEqual(await keysPrinted(), [], "with the ship filter open, a key is printed");
    // (Over the map by the list of what still may be; its rows stay small until R2 rebuilds it in its drawer, so
    // the small check runs with it closed, as with Settings.)
    const allowed = ["#slot-notes", "#slot-alert", ...ALWAYS_OVER_THE_MAP, ...STILL_OVER_THE_MAP, ...NEVER_COUNTED];
    assert.deepEqual((await overTheMap()).filter((id) => !allowed.includes(id)), [], "with the ship filter open, something on no list stands over the map");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#ship-filter", { state: "hidden" });
    await slidesSettled(page);
    await layers({ cameras: false });
    // 4. A banner with a chip.
    await layers({ news: true });
    if (!(await visible("#alerts"))) {
      await arrive("serious");
      await until(() => visible("#alerts"), "the banner did not show");
      await sleep(3400);   // its flash is over
    }
    await dock(false);
    await check("a banner with a chip", "4-banner-chip");
    await page.click("#alert-close");
    await until(async () => (await facts()).alertHidden, "the Alert slot stayed after its banner was dismissed");
    await layers({ news: false });
    await setShipFilter({});
    // 5. Tracked, followed.
    await page.evaluate((id) => {
      const { map, fleet, bus } = window.__maats;
      map.jumpTo({ center: fleet.positionOf(id), zoom: 8, bearing: 0, pitch: 0 });
      bus.emit("fleet:select", { id });
    }, pilot);
    await page.waitForFunction(() => window.__maats.fleet.following, null, { timeout: 5000 });
    await page.waitForSelector("#tracking", { state: "visible" });
    await slidesSettled(page);
    await check("tracked", "5-tracked");
    // 6. Tracked and looking around: a drag lets go, Center shows.
    const map = await page.locator("#map").boundingBox();
    await page.mouse.move(map.x + map.width * 0.3, map.y + map.height * 0.7);
    await page.mouse.down();
    await page.mouse.move(map.x + map.width * 0.3 + 180, map.y + map.height * 0.7 - 50, { steps: 8 });
    await sleep(300);
    await page.mouse.up();
    await page.waitForSelector("#map-center", { state: "visible" });
    await check("tracked and looking around", "6-looking-around");
    // The right-click menu of the tracked ship, open over the map.
    const ship = await page.evaluate((id) => {
      const { map, fleet } = window.__maats;
      const corner = map.getContainer().getBoundingClientRect();
      const at = map.project(fleet.positionOf(id));
      return { x: corner.left + at.x, y: corner.top + at.y };
    }, pilot);
    await page.mouse.click(ship.x, ship.y, { button: "right" });
    await until(() => page.evaluate(() => window.__maats.contextMenu.now().open), "the right-click menu did not open", 5000);
    await sound("the right-click menu open");
    assert.deepEqual(await keysPrinted(), [], "the right-click menu prints a key");
    await shot(page, FOLDER, "j-6-menu");
    await page.keyboard.press("Escape");
    await until(() => page.evaluate(() => !window.__maats.contextMenu.now().open), "Esc left the menu open", 3000);
    await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
    await page.waitForSelector("#details", { state: "hidden" });
    await slidesSettled(page);
    // 7. A camera's card (a made-up camera by a made-up port).
    await layers({ cameras: true });
    await goTo(page, 4.05, 51.95, 12);
    await page.waitForFunction(() => window.__maats.cameras.groups().length > 0, null, { timeout: 15000 });
    const camera = await page.evaluate(() => window.__maats.cameras.groups()[0].ids[0]);
    await page.evaluate((id) => window.__maats.bus.emit("camera:select", { id }), camera);
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "camera", null, { timeout: 8000 });
    await slidesSettled(page);
    await pointerAway();
    await check("a camera's card", "7-camera");
    await page.evaluate(() => window.__maats.bus.emit("camera:select", null));
    await page.waitForSelector("#details", { state: "hidden" });
    await slidesSettled(page);
    await layers({ cameras: false });
    // 8. A country's card with nothing tracked.
    await page.evaluate(() => window.__maats.bus.emit("country:select", { key: "FJ", cc: "FJ", name: "Fiji" }));
    await page.waitForFunction(() => document.getElementById("details").dataset.form === "country", null, { timeout: 5000 });
    await slidesSettled(page);
    await check("a country's card, nothing tracked", "8-country");
    await page.evaluate(() => window.__maats.bus.emit("country:select", null));
    await page.waitForSelector("#details", { state: "hidden" });
    await slidesSettled(page);
    // 9. A place bar.
    await goTo(page, 2.35, 46.5, 5);
    await page.evaluate(() => window.__maats.bus.emit("place:picked",
      { lat: 46.5, lon: 2.35, country: { key: "FR", cc: "FR", name: "France" }, lists: true }));
    await page.waitForSelector("#place-bar", { state: "visible" });
    await check("a place bar", "9-place-bar");
    await page.evaluate(() => window.__maats.bus.emit("place:picked", null));
    // 10. The Moon's close-up (as f).
    await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
    await page.click("#globe-toggle");
    await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "globe", "the globe did not come");
    await pointerAway();
    await mapSettled(page);
    await page.waitForFunction(() => window.__maats.moon().texture !== "none" && window.__maats.moon().relief, null, { timeout: 20000 });
    const { lon, lat } = await moon();
    await goTo(page, lon - 6, lat + 3, 1.6);
    await pointerAway();
    await until(async () => (await moon()).opacity === (await moon()).target, async () => `the Moon did not settle: ${JSON.stringify(await moon())}`, 5000);
    const seen = await moon();
    const box = await page.locator("#map").boundingBox();
    await page.mouse.click(box.x + seen.x, box.y + seen.y);
    await until(async () => (await moon()).mode === "inspect", "the close-up did not open", 3000);
    await page.waitForFunction(() => !window.__maats.map.isMoving(), null, { timeout: 5000 });
    await pointerAway();
    // (Only at 1366 x 768: a new size would move the close-up's camera.)
    await sound("the Moon's close-up");
    assert.deepEqual(await keysPrinted(), [], "the Moon's close-up prints a key");
    await shot(page, FOLDER, "j-10-moon");
    assert.deepEqual(errors, []);
    nothingLeftThisPc();
  } finally {
    if ((await moon()).mode === "inspect" && await page.isVisible("#moon-back")) {
      await page.click("#moon-back");
      await until(async () => (await moon()).mode !== "inspect", "the close-up did not close", 3000);
    }
    if ((await attr("#globe-toggle", "aria-pressed")) === "true") await page.click("#globe-toggle");
    if (await page.isVisible("#ship-filter")) await page.keyboard.press("Escape");
    await page.evaluate(() => {
      const { bus } = window.__maats;
      bus.emit("place:picked", null);
      bus.emit("country:select", null);
      bus.emit("camera:select", null);
      bus.emit("fleet:select", null);
    });
    await setShipFilter({});
    await layers({ cameras: false, news: false, advisories: false });
    await slidesSettled(page);
    await resize(...SIZES[0]);
  }
});
