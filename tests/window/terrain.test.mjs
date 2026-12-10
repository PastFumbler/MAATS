// The Terrain look in the window (docs/ARCHITECTURE.md, "Terrain"): the real
// page in headless Edge against the real engine with --source fake, in a
// scratch data folder of its own. Into it go a COPY of the test pack's fonts,
// symbols and small street map (world-z5); the made-up terrain pack
// (tests/helpers/tinypacks.py: real terrarium PNG tiles of two made-up cone
// mountains around 8 E, 46 N, zoom 0 to 7) is written beside it and put in
// place by the test while the made-up download runs, as the real job would.
// Nothing is ever downloaded. The folder is deleted at the end; nothing is
// written to tests/data.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && npm run test:window
//
// Two more pages of the same engine try a damaged terrain map and a contour
// worker that cannot be loaded; the main page never sees them.
//
// Screenshots go to tests/artifacts/terrain/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, frameTimes, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, pictureFacts, PYTHON, ROOT, shot, sleep,
  startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "terrain";
const VIEWPORT = { width: 1366, height: 768 };
// The look drawn from the street map alone (the Dark, Light and Neon looks were taken out in 0.3.26).
const STREET_LOOKS = ["ops"];
const FALLBACK = "The Terrain map is not installed: showing Operations.";
const DAMAGED = "The Terrain map looks damaged: remove it in Data → Map library and download it again.";
const CONTOURS_OFF = "Contour lines cannot be drawn on this PC: the map is shown without them.";
const COPERNICUS = "Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH "
  + "2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.";
/** The made-up mountains: the big one at 8 E, 46 N. */
const MOUNTAIN = [8, 46];

let port, home, staging, engine, browser, page, external, errors;

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  // Every page-policy violation the page sees, wherever it comes from.
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const isOpen = async () => (await page.getAttribute("#settings-panel", "data-open")) === "true";
const rowOf = (id) => `#maps-landscape-list li[data-map="${id}"]`;
/** What the map's style is made of now. */
const styleFacts = () => page.evaluate(() => {
  const style = window.__maats.map.getStyle();
  return { sources: Object.keys(style.sources), layers: style.layers.map((layer) => layer.id),
    tone: window.__maats.map.getContainer().dataset.tone };
});
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const contours = () => page.evaluate(() => window.__maats.contours());
const pressed = () => page.$$eval("#toolbar-right button[data-style]", (buttons) =>
  buttons.filter((one) => one.getAttribute("aria-pressed") === "true").map((one) => one.dataset.style));
const engineSettings = () => page.evaluate(async () => (await (await fetch("/api/state")).json()).settings);

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function openTab(tab) {
  if (!(await isOpen())) await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click(`#settings-tab-${tab}`);
  await page.waitForSelector(`#settings-${tab}`, { state: "visible" });
}

async function closePanel() {
  if (await isOpen()) await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
}

async function chooseLook(id) {
  await page.click(`#toolbar-right button[data-style="${id}"]`);
  await until(async () => (await look())?.style === id, async () => `the map draws ${JSON.stringify(await look())}`);
  await mapSettled(page);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-terrain-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  // The made-up terrain pack, written aside first (a few seconds), put in place during the made-up download.
  staging = mkdtempSync(join(tmpdir(), "maats-terrain-pack-"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), staging, "terrain-z7:terrain:7"],
    { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => { window.__notReloaded = true; });
  await goTo(page, MOUNTAIN[0], MOUNTAIN[1], 5.5);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (const folder of [home, staging]) if (folder) rmSync(folder, { recursive: true, force: true });
});

/** Operations as it is before any terrain map, to compare with afterwards. */
const before4 = {};

test("a: without a terrain map there is no Terrain button; Display lists it, disabled, and says where to get it", async () => {
  for (const id of STREET_LOOKS) {
    await chooseLook(id);
    before4[id] = await styleFacts();
  }
  await chooseLook("ops");
  assert.ok(await page.isHidden('#toolbar-right button[data-style="terrain"]'));
  assert.deepEqual(await pressed(), ["ops"]);
  // Key 5 does nothing while Terrain is not there.
  await page.mouse.move(683, 400);
  await page.keyboard.press("5");
  await sleep(300);
  assert.equal((await look()).style, "ops");
  await openTab("display");
  const radio = '#settings-style button[data-style="terrain"]';
  assert.ok(await page.isVisible(radio) && await page.isDisabled(radio));
  assert.equal(await text("#settings-style-terrain-note"), "Download Terrain in Data → Map library");
  assert.equal(await page.getAttribute("#settings-contours", "aria-checked"), "true");
  assert.equal(await page.getAttribute("#settings-tints", "aria-checked"), "true");
  await shot(page, FOLDER, "a-display-without-terrain", page.locator("#settings-panel"));
  // "Open the Map library": the Data tab, with the Landscape group.
  await page.click("#settings-style-get");
  await page.waitForSelector("#settings-data", { state: "visible" });
  await until(async () => (await page.$$eval("#maps-landscape-list li", (rows) => rows.length)) === 3,
    "the landscape rows never came");
  assert.equal(await text("#maps-landscape-head"), "Landscape");
  assert.match(await text("#maps-landscape-note"), /^Adds the Terrain look to the map toolbar\./);
  assert.ok(await page.isHidden("#maps-later"), "nothing is promised for later");
  assert.equal(await text(`${rowOf("terrain-z8")} .map-name`), "Terrain");
  assert.equal(await text(`${rowOf("terrain-z8")} .map-tag`), "Recommended");
  assert.ok(await page.isHidden(`${rowOf("terrain-z7")} .map-tag`));
  assert.equal(await text(`${rowOf("terrain-z8")} .map-get`), "Download · 2.98 GB");
  assert.equal(await text(`${rowOf("terrain-z7")} .map-get`), "Download · 904 MB");
  assert.equal(await text(`${rowOf("terrain-z9")} .map-get`), "Download · 9.79 GB");
  assert.equal(await text(`${rowOf("terrain-z8")} .map-credit`), "Open data, credit required · © Mapterhorn, Copernicus");
  assert.equal(await text(`${rowOf("terrain-z8")} .map-sharp`), "Sharp to zoom 8 (country and region views)");
  await shot(page, FOLDER, "a-library-landscape", page.locator("#settings-panel"));
});

test("b: a terrain map that arrives brings the Terrain button at once, without a reload", async () => {
  await openTab("data");
  const small = rowOf("terrain-z7");
  await page.click(`${small} .map-get`);
  await page.waitForSelector(`${small} .map-progress`, { state: "visible" });
  // While the made-up job runs, the made-up terrain map is put in place (as the real job would at "Installing").
  copyFileSync(join(staging, "terrain-z7.pmtiles"), join(home, "packs", "terrain-z7.pmtiles"));
  await until(async () => (await text(`${small} .map-said`)) === "Installed. The Terrain look is now in the map toolbar.",
    async () => `the row says "${await text(`${small} .map-said`)}"`);
  assert.equal(await text(`${small} .map-get`), "Installed · Remove");
  assert.equal(await text(`${small} .map-use`), "In use");
  await page.waitForSelector('#toolbar-right button[data-style="terrain"]', { state: "visible" });
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  await openTab("display");
  assert.ok(!(await page.isDisabled('#settings-style button[data-style="terrain"]')));
  assert.ok(await page.isHidden("#settings-style-terrain"));
  await closePanel();
});

test("c: the Terrain look: shaded mountains, height colours and contour lines, with the names and borders on top", async () => {
  await goTo(page, MOUNTAIN[0], MOUNTAIN[1], 7.4);
  const firstShot = await shot(page, FOLDER, "c-before-same-view", page.locator("#map"));
  await chooseLook("ops");
  const plain = await shot(page, FOLDER, "c-ops", page.locator("#map"));
  await page.keyboard.press(LOOK_KEYS.terrain);
  await until(async () => (await look())?.style === "terrain", "key 5 did not choose Terrain");
  await mapSettled(page);
  await until(async () => (await contours()).tiles > 0, "no contour tile was made");
  await mapSettled(page);
  const facts = await styleFacts();
  assert.deepEqual(facts.sources, ["basemap", "terrain-dem", "terrain-contours"]);
  assert.equal(facts.tone, "light");
  assert.deepEqual(await pressed(), ["terrain"]);
  // The names and borders of the street map sit on top of everything of the terrain.
  const lastTerrain = Math.max(...facts.layers.map((id, at) => (id.startsWith("terrain-") ? at : -1)));
  for (const id of ["boundaries_country", "places_country", "places_locality", "water_label_ocean"]) {
    assert.ok(facts.layers.indexOf(id) > facts.layers.indexOf("terrain-hillshade"), `${id} is under the relief`);
  }
  assert.ok(facts.layers.indexOf("places_locality") > lastTerrain, "a place name lies under the terrain");
  // The worker made the contour lines: the page policy let it start from the engine's own file.
  const made = await contours();
  assert.equal(made.where, "worker");
  assert.ok((await page.evaluate(() => performance.getEntriesByType("resource").map((entry) => entry.name)))
    .some((name) => name.endsWith("/assets/contour-worker.js")));
  // Lines are drawn: the 200 m band at this zoom, round the made-up mountain.
  const lines = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["terrain-contours-200"] })
    .map((feature) => feature.properties.ele));
  assert.ok(lines.length > 5, `only ${lines.length} contour lines drawn`);
  assert.ok(lines.every((ele) => ele % 200 === 0 && ele > 0 && ele < 3800), `heights ${[...new Set(lines)]}`);
  const labels = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({
    layers: ["places_locality", "places_country", "places_region"] }).length);
  assert.ok(labels > 0, "no place names drawn over the terrain");
  const terrain = await shot(page, FOLDER, "c-terrain", page.locator("#map"));
  await shot(page, FOLDER, "c-terrain-window");
  const changed = await pictureFacts(page, terrain, plain);
  assert.ok(changed.changed > 0.2, `the terrain changed only ${(changed.changed * 100).toFixed(1)} % of the Operations map`);
  assert.ok(firstShot.length > 0);
  // Closer: the 100 m band and labelled index lines.
  await goTo(page, MOUNTAIN[0] + 0.5, MOUNTAIN[1] - 0.3, 9.3);
  await until(async () => (await page.evaluate(() => window.__maats.map.queryRenderedFeatures(
    { layers: ["terrain-contours-100"] }).length)) > 3, "no 100 m lines at zoom 9");
  await shot(page, FOLDER, "c-terrain-close", page.locator("#map"));
  const heightLabels = await page.evaluate(() => window.__maats.map.queryRenderedFeatures(
    { layers: ["terrain-contour-labels-500"] }).map((feature) => feature.properties.ele));
  assert.ok(heightLabels.length > 0 && heightLabels.every((ele) => ele % 500 === 0), `labels ${heightLabels}`);
});

test("d: Contour lines and Height colours switch on and off in Display, at once and saved", async () => {
  await goTo(page, MOUNTAIN[0], MOUNTAIN[1], 7.4);
  await openTab("display");
  const contourRow = page.locator("#settings-contours").locator("..");
  await page.click("#settings-contours");
  await until(async () => !(await styleFacts()).sources.includes("terrain-contours"), "the contour lines stayed");
  assert.equal(await page.getAttribute("#settings-contours", "aria-checked"), "false");
  await until(async () => (await contourRow.locator(".setting-said").textContent()) === "Saved", "not said Saved");
  assert.equal((await engineSettings()).terrain_contours, false);
  let facts = await styleFacts();
  assert.ok(!facts.layers.some((id) => id.startsWith("terrain-contour")) && facts.layers.includes("terrain-tints"));
  await closePanel();
  await mapSettled(page);
  await shot(page, FOLDER, "d-no-contours", page.locator("#map"));
  await openTab("display");
  await page.click("#settings-tints");
  await until(async () => !(await styleFacts()).layers.includes("terrain-tints"), "the height colours stayed");
  assert.equal((await engineSettings()).terrain_tints, false);
  facts = await styleFacts();
  assert.deepEqual(facts.layers.filter((id) => id.startsWith("terrain-")), ["terrain-hillshade"]);
  await closePanel();
  await mapSettled(page);
  await shot(page, FOLDER, "d-hillshade-only", page.locator("#map"));
  // Both back on.
  await openTab("display");
  await page.click("#settings-contours");
  await page.click("#settings-tints");
  await until(async () => {
    const now = await styleFacts();
    return now.layers.includes("terrain-tints") && now.sources.includes("terrain-contours");
  }, "the switches did not come back");
  await until(async () => {
    const saved = await engineSettings();
    return saved.terrain_contours === true && saved.terrain_tints === true;
  }, "not saved");
  await shot(page, FOLDER, "d-display-switches", page.locator("#settings-panel"));
  await closePanel();
});

test("e: the credits follow the look: Mapterhorn and Copernicus while Terrain is drawn", async () => {
  const kept = '#credits-kept [data-credit="terrain"]';
  await until(() => page.isVisible(kept), "no terrain credit in the strip");
  assert.equal(await text(kept), "Terrain: © Mapterhorn, Copernicus");
  assert.equal(await page.getAttribute(`${kept} a`, "href"), "https://mapterhorn.com/attribution");
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  const mapLines = await page.$$eval('#credits-list section[data-group="map"] .credit-line', (lines) =>
    lines.map((line) => line.textContent.replace(/\s+/g, " ").trim()));
  assert.ok(mapLines.some((line) => line.startsWith("© Mapterhorn")), mapLines.join(" | "));
  assert.ok(mapLines.includes("Terrain data: various open-data sources, see mapterhorn.com/attribution"));
  assert.ok(mapLines.includes(COPERNICUS), mapLines.join(" | "));
  await shot(page, FOLDER, "e-credits", page.locator("#credits-panel"));
  await page.click("#credits-close");
  await chooseLook("ops");
  await until(async () => !(await page.isVisible(kept)), "the terrain credit stayed with Operations");
});

test("f: Operations is what it was before any terrain map", async () => {
  for (const id of STREET_LOOKS) {
    await chooseLook(id);
    assert.deepEqual(await styleFacts(), before4[id], `${id} changed`);
  }
  await shot(page, FOLDER, "f-ops-unchanged", page.locator("#map"));
});

test("g: the frame cost with hillshade and contour lines on, panning over the mountains", async () => {
  await goTo(page, MOUNTAIN[0], MOUNTAIN[1], 7.2);
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([240, 90], { duration: 1800 });
    setTimeout(() => map.panBy([-240, -90], { duration: 1800 }), 1850);
  });
  await chooseLook("ops");
  await pan();
  const ops = await frameTimes(page, 3.4);
  await mapSettled(page);
  await chooseLook("terrain");
  const before = await contours();
  await pan();
  const terrain = await frameTimes(page, 3.4);
  await mapSettled(page);
  const after = await contours();
  const tiles = after.tiles - before.tiles;
  console.log(`frames while panning, Operations: median ${ops.median.toFixed(1)} ms, 99th ${ops.p99.toFixed(1)} ms, `
    + `worst ${ops.worst.toFixed(1)} ms; terrain (hillshade, tints, contours): median ${terrain.median.toFixed(1)} ms, `
    + `99th ${terrain.p99.toFixed(1)} ms, worst ${terrain.worst.toFixed(1)} ms; contour tiles made: ${after.tiles} in all, `
    + `${tiles} while panning, ${(after.ms / Math.max(1, after.tiles)).toFixed(1)} ms each on average (in the ${after.where}), `
    + `slowest ${after.slowest.toFixed(1)} ms; ${after.given_up} given up by the map before they were made`);
  assert.ok(terrain.median <= Math.max(20, ops.median + 6),
    `Terrain costs frames: ${terrain.median.toFixed(1)} ms against ${ops.median.toFixed(1)} ms`);
});

test("h: the terrain map removed while Terrain is chosen: Operations is drawn, and that is said once", async () => {
  await chooseLook("terrain");
  assert.equal((await engineSettings()).map_style, "terrain");
  // Counted from now: each time the toolbar's line comes into sight.
  await page.evaluate(() => {
    window.__saidTimes = 0;
    const said = document.getElementById("style-said");
    new MutationObserver(() => { if (!said.hidden) window.__saidTimes++; })
      .observe(said, { attributes: true, attributeFilter: ["hidden"] });
  });
  await openTab("data");
  const small = rowOf("terrain-z7");
  await page.click(`${small} .map-get`);
  await page.waitForSelector(`${small} .map-confirm`, { state: "visible" });
  assert.match(await text(`${small} .map-ask`),
    /^Remove Terrain, small \(\d[\d.]* (KB|MB)\)\? You can download it again later\. The Terrain look goes with it\.$/);
  await page.click(`${small} .map-yes`);
  await until(async () => /^Removed\. /.test(await text(`${small} .map-said`)),
    async () => `the row says "${await text(`${small} .map-said`)}"`);
  assert.ok(!existsSync(join(home, "packs", "terrain-z7.pmtiles")));
  await closePanel();
  await until(async () => (await look())?.style === "ops", async () => `the map draws ${JSON.stringify(await look())}`);
  assert.deepEqual(await look(),
    { style: "ops", wanted: "terrain", fellBack: true, heights: { terrain: false, seabed: false } });
  await page.waitForSelector("#style-said", { state: "visible" });
  assert.equal(await text("#style-said"), FALLBACK);
  assert.deepEqual(await pressed(), ["ops"]);
  assert.ok(await page.isHidden('#toolbar-right button[data-style="terrain"]'));
  await mapSettled(page);
  await shot(page, FOLDER, "h-fallback");
  assert.deepEqual((await styleFacts()).layers, before4.ops.layers);
  // The choice itself is kept: a terrain map that comes back is drawn again.
  assert.equal((await engineSettings()).map_style, "terrain");
  // More state changes say nothing more.
  await page.keyboard.press("s");
  await sleep(600);
  await page.keyboard.press("s");
  await sleep(600);
  assert.equal(await page.evaluate(() => window.__saidTimes), 1);
  await openTab("display");
  assert.equal(await text("#settings-style-said"), FALLBACK);
  assert.ok(await page.isDisabled('#settings-style button[data-style="terrain"]'));
  await closePanel();
});

/**
 * A second page of the same engine (a new start of the window, as far as the
 * page knows), opened with `extra` routes, for the cases the main page must
 * not see. Closed by the caller.
 */
async function secondPage(extra) {
  const opened = await openPage(browser, port, VIEWPORT, async (p) => {
    await prepare(p);
    await extra?.(p);
  });
  const q = opened.page;
  const facts = () => q.evaluate(() => ({
    look: window.__maats.bus.latest("map:look"), contours: window.__maats.contours(),
    said: document.getElementById("style-said").hidden ? "" : document.getElementById("style-said").textContent,
    layers: window.__maats.map.getStyle().layers.map((layer) => layer.id),
  }));
  return { ...opened, facts };
}

test("i: a damaged terrain map (a good header, tiles that cannot be read) is said once, without errors", async () => {
  // The made-up terrain map with its tiles overwritten by made-up garbage, in place by hand.
  const body = readFileSync(join(staging, "terrain-z7.pmtiles"));
  const tilesFrom = Number(body.readBigUInt64LE(56)), tilesLength = Number(body.readBigUInt64LE(64));
  body.fill(0x5a, tilesFrom, tilesFrom + tilesLength);
  writeFileSync(join(home, "packs", "terrain-z7.pmtiles"), body);
  const second = await secondPage();
  try {
    const q = second.page;
    // The saved look is still Terrain: the new page draws it from the damaged map.
    await goTo(q, MOUNTAIN[0], MOUNTAIN[1], 7.4);
    await until(async () => (await second.facts()).said === DAMAGED,
      async () => `the toolbar says ${JSON.stringify(await second.facts())}`);
    const facts = await second.facts();
    assert.deepEqual(facts.look,
      { style: "terrain", wanted: "terrain", fellBack: false, heights: { terrain: true, seabed: false } });
    await shot(q, FOLDER, "i-damaged", q.locator("#map"));
    // More failed tiles say nothing more.
    await q.evaluate(() => {
      window.__notes = [];
      window.__maats.bus.on("map:note", (note) => window.__notes.push(note.words));
    });
    await goTo(q, MOUNTAIN[0] + 2, MOUNTAIN[1] - 1, 7.8);
    await goTo(q, MOUNTAIN[0] - 1, MOUNTAIN[1] + 0.5, 6.6);
    assert.deepEqual(await q.evaluate(() => window.__notes), []);
    assert.deepEqual(await q.evaluate(() => window.__policy), []);
    assert.deepEqual(second.external, []);
    assert.deepEqual(second.errors, []);
  } finally {
    await second.context.close();
  }
});

test("j: the contour worker refused (its file answers 404): Terrain without contour lines, said once, the map smooth", async () => {
  copyFileSync(join(staging, "terrain-z7.pmtiles"), join(home, "packs", "terrain-z7.pmtiles"));
  const second = await secondPage((p) => p.route((url) => url.pathname === "/assets/contour-worker.js",
    (route) => route.fulfill({ status: 404, body: "" })));
  try {
    const q = second.page;
    await goTo(q, MOUNTAIN[0], MOUNTAIN[1], 7.4);
    await until(async () => (await second.facts()).contours.where === "off",
      async () => `the contour lines: ${JSON.stringify((await second.facts()).contours)}`);
    await mapSettled(q);
    const facts = await second.facts();
    assert.equal(facts.said, CONTOURS_OFF);
    assert.equal(facts.look.style, "terrain");
    assert.ok(facts.layers.includes("terrain-hillshade") && facts.layers.includes("terrain-tints"));
    assert.equal(await q.evaluate(() => window.__maats.map.queryRenderedFeatures(
      { layers: ["terrain-contours-200"] }).length), 0, "contour lines were drawn without the worker");
    assert.equal(facts.contours.tiles, 0, "a contour tile was made on the page");
    // Panning over the mountains: the frames stay smooth, and nothing more is said.
    await q.evaluate(() => {
      window.__notes = [];
      window.__maats.bus.on("map:note", (note) => window.__notes.push(note.words));
      const { map } = window.__maats;
      map.panBy([240, 90], { duration: 1500 });
    });
    const frames = await frameTimes(q, 1.6);
    await mapSettled(q);
    console.log(`frames without the contour worker: median ${frames.median.toFixed(1)} ms, 99th ${frames.p99.toFixed(1)} ms`);
    assert.ok(frames.median <= 20, `frames ${frames.median.toFixed(1)} ms`);
    assert.deepEqual(await q.evaluate(() => window.__notes), []);
    await shot(q, FOLDER, "j-no-worker", q.locator("#map"));
    assert.deepEqual(await q.evaluate(() => window.__policy), []);
    assert.deepEqual(second.external, []);
    // The one refused file, and nothing else.
    assert.deepEqual(second.errors.filter((error) => !/contour-worker\.js|status of 404/.test(error)), []);
    assert.ok(second.errors.some((error) => /contour-worker\.js/.test(error)), second.errors.join(" | "));
  } finally {
    await second.context.close();
  }
});

test("k: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
