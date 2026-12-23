// Hazard filters (docs/ARCHITECTURE.md, "Hazard filters"): the real page in
// headless Edge against the real engine with --source fake, whose 16 made-up
// natural hazards (engine/hazards/fake.py) are of every kind and every
// severity, two with a storm track and three with a warning's outline, and
// whose made-up disease outbreaks put 7 symbols on the map (the kind "How
// serious" never leaves out: an agency's level is not a severity):
//
//   - the Filter button under the Hazards switch (greyed while Hazards is
//     off) opens Settings on its Hazards tab with the filters unfolded: a
//     tick box per kind with its sign and how many are held, All and None,
//     and "How serious"; the left toolbar still fits, with the markets
//     ribbon on or off, at every height from 560 pixels and around each
//     height where its switches change to side by side or back;
//   - unticking a kind takes its symbols, outlines and tracks off the map,
//     out of reach of the pointer, and off the Hazards switch's count;
//     ticking it brings them back; None, then All;
//   - "Serious and up" and "Severe only";
//   - a new big hazard the filter leaves out never flashes (not even when the
//     filter lets it in later); one it lets in does; one on show leaves the
//     banner when the filter changes to leave it out;
//   - the hazard open on its card stays;
//   - kept over a reload (also a change made just before the page goes);
//   - the globe and the flat map across the 180 degree line;
//   - the frame times with the made-up fleet: no slower with a filter;
//   - no page-policy violation, nothing left this PC.
//
// A data folder of its own (a COPY of the test map pack, deleted afterwards).
// Every hazard, place and address here is made up. Screenshots go to
// tests/artifacts/hazardfilters/.
//
//   cd window && npm run test:window

import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "hazardfilters";
const VIEWPORT = { width: 1366, height: 768 };
const SWITCH = '#toolbar-left [data-layer="hazards"]';
const H = (own) => `h:fake-hazards:${own}`;
const KINDS = ["earthquake", "tornado", "flood", "storm", "wildfire", "volcano", "ice", "outbreak"];
/**
 * The made-up hazards by kind, and by severity (engine/hazards/fake.py): 16 natural ones and 8 outbreak symbols (the
 * CDC's 7 and a made-up UK report's own).
 */
const HELD_BY_KIND = { earthquake: 4, tornado: 1, flood: 3, storm: 2, wildfire: 2, volcano: 2, ice: 2, outbreak: 8 };
const HELD = 24;
/** The outbreak symbols: shown whatever "How serious" says. */
const OUTBREAKS = ["example-fever-greece.GR", "sample-flu-fiji.FJ", "made-up-pox-europe.FI", "made-up-pox-europe.NO",
  "made-up-pox-europe.CZ", "test-cough-tonga.TO", "example-rash-australia.AU", "test-rash-in-netherlands.NL"];
const SERIOUS = ["quake-1", "quake-2", "storm-1", "fire-1", "volcano-1", "volcano-2", "flood-1", "tornado-1", "flood-2",
  ...OUTBREAKS];
const SEVERE = ["quake-1", "storm-1", "fire-1", "tornado-1", ...OUTBREAKS];

let port, home, engine, browser, page, external, errors;

async function prepare(p) {
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const hidden = async (selector) => { await slidesSettled(page); return page.isHidden(selector); };
const probe = (what) => page.evaluate((what) => window.__maats.hazards[what](), what);
const spots = () => probe("spots");
const shownIds = async () => (await probe("filtered")).ids.map((id) => id.split(":")[2]).sort();
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const pointerAway = () => page.mouse.move(30, 700);
const areaCount = async () => (await probe("areas"))?.features ?? 0;

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

const ask = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const reply = await fetch(path, { method, headers: { "Content-Type": "application/json" },
    body: body === null ? undefined : JSON.stringify(body) });
  return { status: reply.status, body: reply.status === 204 ? null : await reply.json() };
}, [method, path, body ?? null]);

async function hazardsOn() {
  if ((await attr(SWITCH, "aria-pressed")) !== "true") {
    await pointerAway();
    await page.keyboard.press("z");
  }
  await until(async () => (await probe("hazards")).length >= HELD, "the hazards did not come");
}

async function layer(key, id, on) {
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

/** Settings open on its Hazards tab, the filters unfolded (through the toolbar's Filter button). */
async function filters() {
  const open = !(await hidden("#settings-panel")) && (await attr("#settings-tab-hazards", "aria-selected")) === "true";
  if (!open) await page.click("#hazard-filter-open");
  await page.waitForSelector("#hazard-filters", { state: "visible" });
}

async function closeSettings() {
  if (!(await hidden("#settings-panel"))) await page.click("#settings-close");
}

const box = (kind) => `#hazard-filter-kinds input[data-kind="${kind}"]`;

/** Ticks or unticks a kind's box, and waits for the map side to have it. */
async function tick(kind, on) {
  await filters();
  if ((await page.isChecked(box(kind))) !== on) await page.click(box(kind));
  await until(async () => (await page.isChecked(box(kind))) === on, `${kind} was not ${on ? "ticked" : "unticked"}`);
}

async function severity(value) {
  await filters();
  await page.click(`#hazard-filter-severity [data-severity="${value}"]`);
  await until(async () => (await attr(`#hazard-filter-severity [data-severity="${value}"]`, "aria-checked")) === "true",
    `severity ${value} was not chosen`);
}

/** Back to no filter at all, saved. */
async function clearFilter() {
  await filters();
  if (!(await page.isDisabled('#hazard-filter-kinds [data-kinds="all"]'))) await page.click('#hazard-filter-kinds [data-kinds="all"]');
  await severity(1);
  await until(async () => JSON.stringify((await engineState()).settings.hazard_filter) === "{}", "no filter was not saved");
  await until(async () => (await probe("filtered")).shown === (await probe("filtered")).held, "the map did not follow");
}

/** Each symbol drawn, picked where the probe says; the ones the filter leaves out never picked where they are. */
const alignment = (left) => page.evaluate((left) => {
  const m = window.__maats;
  const corner = m.map.getContainer().getBoundingClientRect();
  const width = m.map.getCanvas().clientWidth, height = m.map.getCanvas().clientHeight;
  const inside = (x, y) => x > 14 && y > 14 && x < width - 14 && y < height - 14;
  const pick = (x, y, radius) => m.fleet.overlay.pickObject({ x, y, radius, layerIds: ["hazard-halo", "hazard-plates"] })?.object ?? null;
  const all = m.hazards.spots().map((spot) => ({ spot, x: spot.x - corner.left, y: spot.y - corner.top,
    near: m.nearSide(spot.lon, spot.lat) })).filter((one) => inside(one.x, one.y) && one.near);
  const lone = all.filter((one) => all.every((other) => other === one || Math.hypot(other.x - one.x, other.y - one.y) > 30));
  const misses = lone.filter((one) => pick(one.x, one.y, 2)?.id !== one.spot.id).map((one) => one.spot.id);
  // Where each hazard left out lies (every world copy near the middle): nothing of it is picked there.
  const middle = m.map.getCenter().lng;
  const leftOut = m.hazards.hazards().filter((hazard) => left.includes(hazard.id));
  const pickedOut = [];
  for (const hazard of leftOut) {
    const at = m.map.project([hazard.lon + 360 * Math.round((middle - hazard.lon) / 360), hazard.lat]);
    if (!inside(at.x, at.y)) continue;
    if (pick(at.x, at.y, 3)?.id === hazard.id) pickedOut.push(hazard.id);
  }
  return { spots: all.length, misses, pickedOut, drawn: m.hazards.spots().map((spot) => spot.id) };
}, left);

const arrive = async () => {
  const reply = await ask("POST", "/api/test/hazards", { arrive: true });
  assert.equal(reply.status, 200, JSON.stringify(reply));
  return reply.body.id;
};

function nothingLeftThisPc() {
  assert.deepEqual(external, [], "the page asked for something outside this machine");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-hazardfilters-"));
  cpSync(join(TEST_HOME, "packs"), join(home, "packs"), { recursive: true });
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 0, 20, 1.3);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: the Filter button under Hazards opens the filters, every kind with its sign and count; the toolbar still fits", async () => {
  // Straight under the Hazards switch, greyed while Hazards is off.
  assert.equal(await page.evaluate(() => document.querySelector('#toolbar-left [data-layer="hazards"]').nextElementSibling.id),
    "hazard-tools");
  assert.equal(await page.evaluate(() => document.querySelector("#hazard-tools").firstElementChild.id), "hazard-filter-open");
  assert.ok(await page.isDisabled("#hazard-filter-open"));
  assert.equal(await attr("#hazard-filter-open", "data-tip"), "Switch on Hazards to filter them");
  assert.equal(await text("#hazard-filter-open"), "Filter");
  assert.deepEqual((await engineState()).settings.hazard_filter, {});
  await hazardsOn();
  await until(async () => !(await page.isDisabled("#hazard-filter-open")), "the Filter button stayed greyed");
  assert.equal(await attr("#hazard-filter-open", "data-tip"), "Choose which hazards to show: kind and how serious");
  assert.equal(await attr("#hazard-filter-open", "data-active"), "false");
  assert.equal(await text(`${SWITCH} .tool-value`), "24");
  assert.equal(await attr(SWITCH, "data-filtered"), "false");
  // Pressed: Settings on its Hazards tab, the filters unfolded at its top.
  await page.click("#hazard-filter-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  assert.equal(await attr("#settings-tab-hazards", "aria-selected"), "true");
  assert.ok(!(await hidden("#hazard-filters")));
  assert.equal(await attr("#hazard-filters-open", "aria-expanded"), "true");
  assert.equal(await text("#hazard-filters-words"), "Filters: all hazards");
  const rows = await page.$$eval("#hazard-filter-kinds label[data-kind]", (all) => all.map((row) => ({
    kind: row.dataset.kind, checked: row.querySelector("input").checked, sign: row.querySelector("svg")?.dataset.kind,
    name: row.querySelector(".news-topic-name").textContent, count: Number(row.querySelector(".news-topic-count").textContent),
  })));
  assert.deepEqual(rows.map((row) => row.kind), KINDS);
  assert.ok(rows.every((row) => row.checked && row.sign === row.kind), JSON.stringify(rows));
  assert.deepEqual(Object.fromEntries(rows.map((row) => [row.kind, row.count])), HELD_BY_KIND);
  assert.equal(rows.find((row) => row.kind === "flood").name, "Floods and flood warnings");
  assert.equal(rows.find((row) => row.kind === "tornado").name, "Tornado warnings");
  assert.equal(rows.find((row) => row.kind === "outbreak").name, "Disease outbreaks");
  assert.ok(await page.isDisabled('#hazard-filter-kinds [data-kinds="all"]'));
  assert.ok(!(await page.isDisabled('#hazard-filter-kinds [data-kinds="none"]')));
  assert.deepEqual(await page.$$eval("#hazard-filter-severity [role=radio]", (all) => all.map((one) =>
    [one.dataset.severity, one.textContent, one.getAttribute("aria-checked")])),
  [["1", "All", "true"], ["2", "Serious and up", "false"], ["3", "Severe only", "false"]]);
  assert.equal(await text("#hazard-filter-summary"), "Showing every hazard held: 24");
  // The sources below say "held", not "on the map".
  assert.match(await text('#settings-hazards-list li[data-source="fake-hazards"]'), /16 held/);
  await shot(page, FOLDER, "a-filters", page.locator("#settings-panel"));
  // Folded and unfolded by its own button.
  await page.click("#hazard-filters-open");
  assert.ok(await hidden("#hazard-filters"));
  assert.equal(await attr("#hazard-filters-open", "aria-expanded"), "false");
  await page.click("#hazard-filters-open");
  assert.ok(!(await hidden("#hazard-filters")));
  await closeSettings();
  // The keyboard: Enter on the button opens it with the keyboard in the first box.
  await page.focus("#hazard-filter-open");
  await page.keyboard.press("Enter");
  await until(() => page.evaluate(() => document.activeElement?.matches('#hazard-filter-kinds input[data-kind="earthquake"]')),
    "the keyboard did not go to the first box");
  await closeSettings();
  // The left toolbar still fits, one more row under Hazards (and Travel advice, Ports and Airports under that:
  // eleven switches), with the markets ribbon off and on. Its own height (a container query) chooses its steps:
  // its switches side by side where the inside of the toolbar is 68.1rem high or less, every row a little lower
  // at 41.6rem or less, smaller signs and lettering at 35.2rem or less. The heights here are on either side of
  // where that changes (measured again on 16 December 2026, with the taller strips of stage R1: the lettering
  // grows with the window's width up to 2960 wide, and the ribbon takes 2.3rem), and the lowest toolbar there is,
  // 3840 x 560 with the ribbon on, where the switches also give up their last padding (24.95rem or less inside).
  const SIZES = [
    // [width, height, ribbon on, how the switches stand (null: either, at a switch-over)]
    [1000, 560, false, "lower"], [1366, 624, false, null], [1366, 626, false, "side by side"],
    [1280, 720, false, "side by side"], [1366, 768, false, "side by side"], [1366, 969, false, null],
    [1366, 971, false, "one above the other"], [1366, 1000, false, "one above the other"], [1920, 560, false, "smallest"],
    [1920, 599, false, null], [1920, 601, false, "lower"], [1920, 691, false, null], [1920, 693, false, "side by side"],
    [1920, 1072, false, null], [1920, 1074, false, "one above the other"], [1920, 1080, false, "one above the other"],
    [3840, 560, false, "smallest"], [3840, 707, false, null], [3840, 709, false, "lower"],
    [1000, 560, true, "smallest"], [1000, 570, true, null], [1000, 572, true, "lower"],
    [1366, 654, true, null], [1366, 656, true, "side by side"],
    [1366, 768, true, "side by side"], [1366, 999, true, null], [1366, 1001, true, "one above the other"],
    [1920, 560, true, "smallest"], [1920, 632, true, null], [1920, 634, true, "lower"], [1920, 724, true, null],
    [1920, 726, true, "side by side"], [1920, 1080, true, "side by side"], [1920, 1105, true, null],
    [1920, 1107, true, "one above the other"], [2560, 560, true, "smallest"], [2560, 702, true, null],
    [2560, 704, true, "lower"], [3840, 560, true, "smallest"], [3840, 572, true, null], [3840, 574, true, "smallest"],
    [3840, 1320, true, "one above the other"],
  ];
  try {
    for (const [width, height, ribbon, expected] of SIZES) {
      if (ribbon !== !(await hidden("#markets"))) {
        await page.setViewportSize(VIEWPORT);
        await layer("m", "markets", ribbon);
        await page.waitForSelector("#markets", { state: ribbon ? "visible" : "hidden" });
      }
      await page.setViewportSize({ width, height });
      await sleep(300);
      const seen = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-left");
        const edge = bar.getBoundingClientRect();
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
        const tool = getComputedStyle(bar.querySelector(".tool"));
        const button = document.getElementById("hazard-filter-open").getBoundingClientRect();
        // Every switch, Filter row and "1 more later" wholly inside the toolbar.
        const rows = [...bar.children].map((row) => row.getBoundingClientRect()).filter((at) => at.height > 0);
        return {
          fits: bar.scrollHeight <= bar.clientHeight,
          rows: rows.every((at) => at.top >= edge.top - 0.5 && at.bottom <= edge.bottom + 0.5),
          button: button.height > 0,
          stand: parseFloat(getComputedStyle(bar.querySelector(".tool .icon")).width) < 1.25 * rem - 0.5 ? "smallest"
            : parseFloat(tool.paddingTop) < 0.2 * rem - 0.5 ? "lower"
            : tool.gridTemplateColumns.split(" ").length > 1 ? "side by side" : "one above the other",
        };
      });
      const where = `${width} x ${height}, the ribbon ${ribbon ? "on" : "off"}`;
      assert.ok(seen.fits && seen.rows && seen.button, `the left toolbar does not fit at ${where}: ${JSON.stringify(seen)}`);
      if (expected) assert.equal(seen.stand, expected, `the switches do not stand ${expected} at ${where}`);
      if (expected) await shot(page, FOLDER, `a-toolbar-${width}x${height}${ribbon ? "-ribbon" : ""}`, page.locator("#toolbar-left"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
    await layer("m", "markets", false);
  }
  nothingLeftThisPc();
});

test("b: unticking a kind takes its symbols, outlines and tracks off the map and the count; ticking brings them back", async () => {
  await goTo(page, 0, 20, 1.3);
  assert.deepEqual(await probe("filtered"), { held: HELD, shown: HELD, ids: (await probe("filtered")).ids });
  await until(async () => (await areaCount()) === 3, "the three outlines are not there");
  assert.equal(await probe("tracks"), 2);
  // Floods and flood warnings off: three hazards, two of them warnings with outlines.
  await tick("flood", false);
  await until(async () => (await probe("filtered")).shown === 21, "the floods did not leave");
  assert.ok((await shownIds()).every((id) => !id.startsWith("flood")), (await shownIds()).join(" "));
  assert.ok((await spots()).every((spot) => spot.kind !== "flood"), "a flood symbol is drawn");
  await until(async () => (await areaCount()) === 1, "the flood warnings' outlines stayed");
  assert.equal(await text(`${SWITCH} .tool-value`), "21 of 24");
  assert.equal(await attr(SWITCH, "data-filtered"), "true");
  assert.equal(await text("#hazard-filters-words"), "Filters: 7 of 8 kinds");
  assert.equal(await attr("#hazard-filters-open", "data-active"), "true");
  // The word stays "Filter" beside the Outbreaks button; amber and the name screen readers hear say it is on.
  assert.equal(await text("#hazard-filter-open"), "Filter");
  assert.equal(await attr("#hazard-filter-open", "aria-label"), "Filter on");
  assert.equal(await attr("#hazard-filter-open", "data-active"), "true");
  try {
    for (const { width, height } of [{ width: 1000, height: 560 }, { width: 1920, height: 1080 }, VIEWPORT]) {
      await page.setViewportSize({ width, height });
      await sleep(300);
      const seen = await page.evaluate(() => {
        const button = document.querySelector("#hazard-filter-open");
        const words = document.querySelector("#hazard-filter-open-text").getBoundingClientRect();
        const outbreaks = document.querySelector("#outbreaks-open").getBoundingClientRect();
        return { scroll: button.scrollWidth, client: button.clientWidth, words: words.right, outbreaks: outbreaks.left };
      });
      assert.ok(seen.scroll <= seen.client && seen.words <= seen.outbreaks,
        `the Filter button's words do not fit at ${width} by ${height}: ${JSON.stringify(seen)}`);
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  assert.equal(await text("#hazard-filter-summary"), "Showing 21 of 24 hazards");
  // The boxes still count every hazard held.
  assert.equal(await text('#hazard-filter-kinds label[data-kind="flood"] .news-topic-count'), "3");
  // Storms off: their tracks go too.
  await tick("storm", false);
  await until(async () => (await probe("tracks")) === 0, "the storm tracks stayed");
  assert.equal(await text(`${SWITCH} .tool-value`), "19 of 24");
  // Tornado warnings off: no outline left, and the map's source and layers go.
  await tick("tornado", false);
  await until(async () => (await areaCount()) === 0, "the tornado warning's outline stayed");
  assert.equal(await text(`${SWITCH} .tool-value`), "18 of 24");
  await until(async () => (await probe("areas"))?.source === false, "the outlines' source stayed in the map");
  await shot(page, FOLDER, "b-three-kinds-off", page.locator("#map"));
  // Nothing left out can be pointed at or clicked: over Alabama the tornado warning is not found.
  await closeSettings();
  await goTo(page, -86.8, 33.5, 6.5);
  const facts = await alignment([H("tornado-1"), H("flood-2")]);
  assert.deepEqual(facts.pickedOut, [], "a hazard left out was picked");
  assert.ok(!facts.drawn.includes(H("tornado-1")), "the tornado warning is drawn");
  const at = await page.evaluate(() => {
    const { map } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const p = map.project([-86.8, 33.5]);
    return { x: corner.left + p.x, y: corner.top + p.y };
  });
  await page.mouse.move(at.x - 6, at.y - 6);
  await page.mouse.move(at.x, at.y);
  await sleep(400);
  assert.ok(await hidden("#hover-card"), "the hover card showed for a hazard left out");
  await page.mouse.click(at.x, at.y);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("hazard:select") ?? null), null, "a hazard left out opened its card");
  // Ticked again: back on the map, with their outlines and tracks.
  await pointerAway();
  for (const kind of ["flood", "storm", "tornado"]) await tick(kind, true);
  await until(async () => (await probe("filtered")).shown === HELD, "the kinds did not come back");
  await until(async () => (await areaCount()) === 3, "the outlines did not come back");
  await closeSettings();
  await until(async () => (await spots()).some((spot) => spot.id === H("tornado-1")), "the tornado warning is not drawn again");
  assert.equal(await text(`${SWITCH} .tool-value`), "24");
  assert.equal(await attr(SWITCH, "data-filtered"), "false");
  await goTo(page, 180, -10, 2.6);
  await until(async () => (await probe("tracks")) >= 1, "the storm track did not come back");
  nothingLeftThisPc();
});

test("c: None, then All", async () => {
  await goTo(page, 0, 20, 1.3);
  await filters();
  await page.click('#hazard-filter-kinds [data-kinds="none"]');
  await until(async () => (await probe("filtered")).shown === 0, "None left hazards on the map");
  for (const kind of KINDS) assert.equal(await page.isChecked(box(kind)), false, kind);
  assert.deepEqual(await spots(), []);
  assert.equal(await probe("tracks"), 0);
  await until(async () => (await areaCount()) === 0, "outlines stayed with None");
  assert.equal(await text(`${SWITCH} .tool-value`), "0 of 24");
  assert.equal(await text("#hazard-filters-words"), "Filters: no kind ticked");
  assert.ok(await page.isDisabled('#hazard-filter-kinds [data-kinds="none"]'));
  await shot(page, FOLDER, "c-none");
  await page.click('#hazard-filter-kinds [data-kinds="all"]');
  await until(async () => (await probe("filtered")).shown === HELD, "All did not bring them back");
  for (const kind of KINDS) assert.equal(await page.isChecked(box(kind)), true, kind);
  await until(async () => (await areaCount()) === 3, "the outlines did not come back with All");
  assert.equal(await text(`${SWITCH} .tool-value`), "24");
  assert.equal(await text("#hazard-filters-words"), "Filters: all hazards");
  // The keyboard: the button pressed is greyed at once, so the keyboard goes to the other of the pair, never to nowhere.
  const focused = () => page.evaluate(() => {
    const at = document.activeElement;
    return at?.dataset?.kinds ?? at?.tagName ?? null;
  });
  assert.equal(await focused(), "none", "after a click on All the keyboard is not on None");
  await page.keyboard.press("Enter");
  await until(async () => (await probe("filtered")).shown === 0, "Enter on None left hazards on the map");
  assert.ok(await page.isDisabled('#hazard-filter-kinds [data-kinds="none"]'));
  assert.equal(await focused(), "all", "after Enter on None the keyboard is not on All");
  await page.keyboard.press("Space");
  await until(async () => (await probe("filtered")).shown === HELD, "Space on All did not bring them back");
  assert.ok(await page.isDisabled('#hazard-filter-kinds [data-kinds="all"]'));
  assert.equal(await focused(), "none", "after Space on All the keyboard is not on None");
  await until(async () => JSON.stringify((await engineState()).settings.hazard_filter) === "{}", "All was not saved as no filter");
  nothingLeftThisPc();
});

test("d: How serious: Serious and up, then Severe only; with a kind unticked too", async () => {
  await goTo(page, 0, 20, 1.3);
  await severity(2);
  await until(async () => (await probe("filtered")).shown === SERIOUS.length, "Serious and up did not filter");
  assert.deepEqual(await shownIds(), [...SERIOUS].sort());
  assert.ok((await spots()).every((spot) => spot.severity >= 2 || spot.kind === "outbreak"), "a minor hazard is drawn");
  await until(async () => (await areaCount()) === 2, "the minor flood warning's outline stayed");
  assert.equal(await probe("tracks"), 1);
  assert.equal(await text(`${SWITCH} .tool-value`), "17 of 24");
  assert.equal(await text("#hazard-filters-words"), "Filters: serious and up");
  await severity(3);
  await until(async () => (await probe("filtered")).shown === SEVERE.length, "Severe only did not filter");
  assert.deepEqual(await shownIds(), [...SEVERE].sort());
  assert.ok((await spots()).every((spot) => spot.severity === 3 || spot.kind === "outbreak"), "a hazard less than severe is drawn");
  await until(async () => (await areaCount()) === 1, "outlines of less than severe warnings stayed");
  assert.equal(await text(`${SWITCH} .tool-value`), "12 of 24");
  await shot(page, FOLDER, "d-severe-only");
  // With a kind unticked as well: both must pass.
  await tick("wildfire", false);
  await until(async () => (await probe("filtered")).shown === SEVERE.length - 1, "the kind and the severity do not both count");
  assert.equal(await text("#hazard-filters-words"), "Filters: 7 of 8 kinds, severe only");
  assert.equal(await text("#hazard-filter-summary"), "Showing 11 of 24 hazards");
  // The arrow keys move the choice, as in any group of radio buttons.
  await page.focus('#hazard-filter-severity [data-severity="3"]');
  await page.keyboard.press("ArrowLeft");
  await until(async () => (await attr('#hazard-filter-severity [data-severity="2"]', "aria-checked")) === "true",
    "Left did not move the choice");
  await until(async () => (await probe("filtered")).shown === SERIOUS.length - 1, "the map did not follow the key");
  await clearFilter();
  nothingLeftThisPc();
});

test("e: a new big hazard the filter leaves out never flashes; one it lets in does; one on show leaves with the filter", async () => {
  await closeSettings();
  await goTo(page, 0, 20, 1.3);
  assert.ok(await hidden("#alerts"), "a banner before anything arrived");
  // Earthquakes unticked: a strong one arrives, is held, and neither flashes nor is drawn.
  await tick("earthquake", false);
  const first = await arrive();
  await until(async () => (await probe("hazards")).some((hazard) => hazard.id === first), "the earthquake never came", 12000);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("hazards").alerts.length)) > 0,
    "the engine did not list the alert");
  await sleep(800);
  assert.ok(await hidden("#alerts"), "an earthquake the filter leaves out flashed");
  assert.ok(!(await probe("filtered")).ids.includes(first));
  // Ticked again, it is on the map, but it does not flash now: it was not new any more (nor later: see below).
  await tick("earthquake", true);
  await until(async () => (await probe("filtered")).ids.includes(first), "the earthquake did not come onto the map");
  await sleep(800);
  assert.ok(await hidden("#alerts"), "an earlier earthquake flashed when the filter let it in");
  // Storms unticked (a filter that lets earthquakes in): the next one flashes.
  await tick("storm", false);
  const second = await arrive();
  await until(async () => !(await hidden("#alerts")), "an earthquake the filter lets in did not flash", 12000);
  // Alone: the first one, still listed by the engine, does not join it.
  assert.equal(await attr("#alerts", "data-count"), "1");
  assert.equal(await attr("#alert-open", "data-news"), second);
  await shot(page, FOLDER, "e-banner");
  // Unticked while it is on show: it leaves the banner.
  await tick("earthquake", false);
  await until(async () => hidden("#alerts"), "the banner stayed for an earthquake the filter now leaves out");
  await clearFilter();
  await sleep(800);
  assert.ok(await hidden("#alerts"), "the alert came back when the filter let it in");
  nothingLeftThisPc();
});

test("f: the hazard open on its card stays whatever the filter says, and goes when the card closes", async () => {
  await closeSettings();
  const quake = (await probe("hazards")).find((hazard) => hazard.id === H("quake-1"));
  await goTo(page, quake.lon, quake.lat, 5);
  const spot = (await spots()).find((one) => one.id === H("quake-1"));
  assert.ok(spot, "the earthquake is not drawn");
  await page.mouse.click(spot.x, spot.y);
  await until(async () => (await text("#hazard-title")) === "M 7.2 earthquake", "the card did not open");
  await tick("earthquake", false);
  await until(async () => (await probe("filtered")).ids.filter((id) => id.includes("quake")).length === 1, "the other earthquakes stayed");
  assert.ok((await probe("filtered")).ids.includes(H("quake-1")), "the earthquake on its card left the map");
  assert.ok((await spots()).some((one) => one.id === H("quake-1")), "the earthquake on its card is not drawn");
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("hazard:select")?.id), H("quake-1"));
  assert.equal(await text("#hazard-title"), "M 7.2 earthquake");
  // Not counted on the switch: the earthquakes held (four made up and two that arrived) are all left out.
  const held = (await probe("hazards")).length;
  const quakes = (await probe("hazards")).filter((hazard) => hazard.kind === "earthquake").length;
  assert.equal(await text(`${SWITCH} .tool-value`), `${held - quakes} of ${held}`);
  await closeSettings();
  await shot(page, FOLDER, "f-card-stays");
  // The card closed: it goes.
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => !(await probe("filtered")).ids.includes(H("quake-1")), "the earthquake stayed after its card closed");
  assert.ok(!(await spots()).some((one) => one.id === H("quake-1")));
  await clearFilter();
  await closeSettings();
  nothingLeftThisPc();
});

test("g: kept over a reload, also a change made just before the page goes; saved half a second after the last change", async () => {
  await tick("wildfire", false);
  await tick("ice", false);
  await severity(2);
  const wanted = { kinds_off: ["wildfire", "ice"], min_severity: 2 };
  await until(async () => JSON.stringify((await engineState()).settings.hazard_filter) === JSON.stringify(wanted),
    async () => `not saved: ${JSON.stringify((await engineState()).settings.hazard_filter)}`, 5000);
  assert.deepEqual(JSON.parse(readFileSync(join(home, "settings.json"), "utf8")).hazard_filter, wanted);
  // A change and at once a reload: the waiting save goes as the page goes.
  await tick("volcano", false);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  // (The kinds in their own order: earthquake, tornado, flood, storm, wildfire, volcano, ice, outbreak.)
  const after = { kinds_off: ["wildfire", "volcano", "ice"], min_severity: 2 };
  await until(async () => JSON.stringify((await engineState()).settings.hazard_filter) === JSON.stringify(after),
    async () => `the last change was lost: ${JSON.stringify((await engineState()).settings.hazard_filter)}`, 5000);
  // The page started again with it: the map, the switch and the boxes.
  await until(async () => (await attr(SWITCH, "aria-pressed")) === "true" && (await probe("hazards")).length >= HELD,
    "Hazards did not come back on");
  const expected = (await probe("hazards")).filter((hazard) => (hazard.severity >= 2 || hazard.kind === "outbreak")
    && !["volcano", "wildfire", "ice"].includes(hazard.kind)).length;
  await until(async () => (await probe("filtered")).shown === expected, "the filter was not taken back at the start");
  assert.equal(await text(`${SWITCH} .tool-value`), `${expected} of ${(await probe("hazards")).length}`);
  assert.equal(await attr("#hazard-filter-open", "data-active"), "true");
  await filters();
  for (const kind of KINDS) assert.equal(await page.isChecked(box(kind)), !["volcano", "wildfire", "ice"].includes(kind), kind);
  assert.equal(await attr('#hazard-filter-severity [data-severity="2"]', "aria-checked"), "true");
  await shot(page, FOLDER, "g-after-reload", page.locator("#settings-panel"));
  await clearFilter();
  await closeSettings();
  await mapSettled(page);
  nothingLeftThisPc();
});

test("h: on the globe and on the flat map across the 180 degree line: only what passes is drawn and picked", async () => {
  await severity(3);
  await closeSettings();
  const left = (await probe("hazards")).filter((hazard) => hazard.severity < 3 && hazard.kind !== "outbreak").map((hazard) => hazard.id);
  await globe(true);
  try {
    let checked = 0;
    for (const [lon, lat, zoom] of [[-100, 30, 1.8], [180, 0, 1.6], [140, 40, 2.2]]) {
      await goTo(page, lon, lat, zoom);
      await sleep(500);
      const facts = await alignment(left);
      checked += facts.spots;
      assert.deepEqual(facts.misses, [], `at ${lon},${lat}: not drawn where the map puts them`);
      assert.deepEqual(facts.pickedOut, [], `at ${lon},${lat}: a hazard left out was picked`);
      assert.ok(facts.drawn.every((id) => !left.includes(id)), `at ${lon},${lat}: a hazard left out is drawn`);
      await shot(page, FOLDER, `h-globe-${lon}_${lat}`, page.locator("#map"));
    }
    assert.ok(checked >= 2, `only ${checked} symbols on the ball`);
  } finally {
    await globe(false);
  }
  // The flat map by the 180 degree line: the severe typhoon and its track stay; the serious quake at 179.9 E goes.
  await goTo(page, 180, -10, 2.6);
  const facts = await alignment(left);
  assert.ok(facts.drawn.includes(H("storm-1")), facts.drawn.join(" "));
  assert.ok(!facts.drawn.includes(H("quake-2")), "the serious earthquake by the line is drawn");
  assert.deepEqual(facts.pickedOut, []);
  assert.ok((await probe("tracks")) >= 1, "the severe storm's track is not drawn");
  await shot(page, FOLDER, "h-date-line", page.locator("#map"));
  // The Aleutian flood warning (minor) is left out on both sides of the line.
  await goTo(page, 180, 52, 5.5);
  await until(async () => (await areaCount()) === 1, "the minor warnings' outlines stayed");
  const outline = await page.evaluate(() => {
    const { map } = window.__maats;
    if (!map.getLayer("hazard-areas-fill")) return [[], []];
    return [179.5, 180.8].map((lon) => {
      const at = map.project([lon, 51.95]);
      return map.queryRenderedFeatures([at.x, at.y], { layers: ["hazard-areas-fill"] }).map((f) => f.properties.id);
    });
  });
  assert.ok(outline.every((ids) => !ids.includes(H("flood-3"))), JSON.stringify(outline));
  await clearFilter();
  await closeSettings();
  nothingLeftThisPc();
});

test("i: the frame times with the made-up fleet: no slower with a filter than without, at rest and panning", async () => {
  await layer("s", "ships", true);
  await layer("p", "planes", true);
  await until(async () => {
    const c = await page.evaluate(() => window.__maats.bus.latest("fleet:counts"));
    return (c?.ships ?? 0) > 2500 && (c?.planes ?? 0) > 1000;
  }, "the made-up fleet is not all there", 30000);
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([300, 120], { duration: 1800 });
    setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
  });
  const measureOnce = async (moving) => {
    await goTo(page, -100, 30, 3);
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  let stillWithout, panWithout, stillWith, panWith;
  const without = async () => {
    await clearFilter();
    await closeSettings();
    stillWithout = better(stillWithout, await measureOnce(false));
    panWithout = better(panWithout, await measureOnce(true));
  };
  const withFilter = async () => {
    await tick("flood", false);
    await severity(2);
    await closeSettings();
    stillWith = better(stillWith, await measureOnce(false));
    panWith = better(panWith, await measureOnce(true));
  };
  // Whichever is measured second in a round pans slower on a busy PC, so the
  // order turns round each time: neither side always goes second.
  for (let round = 0; round < 4; round++) {
    if (round % 2 === 0) { await without(); await withFilter(); } else { await withFilter(); await without(); }
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames: at rest without a hazard filter ${said(stillWithout)}, with ${said(stillWith)}; `
    + `panning without ${said(panWithout)}, with ${said(panWith)}`);
  for (const [name, withIt, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withIt.median <= without.median + 2,
      `${name}: the hazard filter costs frames: ${withIt.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
  await clearFilter();
  await closeSettings();
  await layer("s", "ships", false);
  await layer("p", "planes", false);
});

test("j: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
