// The Seabed look in the window (docs/ARCHITECTURE.md, "Seabed (Map
// library)"): the real page in headless Edge against the real engine with
// --source fake, in a scratch data folder of its own. Into it go a COPY of the
// test pack's fonts, symbols and small street map (world-z5) and a made-up
// terrain map (so the Seabed look has the terrain's land, and the Terrain look
// can draw the sea floor beneath its land); the made-up seabed pack
// (tests/helpers/tinypacks.py: 512-pixel terrarium PNG tiles of made-up
// depths, the whole world to zoom 2 and a patch of the Atlantic to zoom 4) is
// written beside it and put in place by the test while the made-up download
// runs, as the real job would. Nothing is ever downloaded. The folders are
// deleted at the end; nothing is written to tests/data.
//
// Also the Map library's Pause and Resume, which the seabed maps have (they are
// downloaded in ranges of their own): the made-up job of the engine pauses and
// carries on in memory.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/seabed/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, PYTHON, ROOT, shot, sleep, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";
import { slidesSettled } from "./harness.mjs";

const FOLDER = "seabed";
const VIEWPORT = { width: 1366, height: 768 };
// The look drawn from the street map alone (the Dark, Light and Neon looks were taken out in 0.3.26).
const STREET_LOOKS = ["ops"];
const FALLBACK = "The Seabed map is not installed: showing Operations.";
const GEBCO = "Sea floor: GEBCO Compilation Group (2026) GEBCO_2026 Grid "
  + "(doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa). Not for navigation.";
const NOT_FOR_NAVIGATION = "Depths are for looking, not for navigation.";
/** A view of the made-up seabed's deeper patch, open sea in the street map (the Atlantic off Africa). */
const SEA_VIEW = [-25, 0];

let port, home, staging, engine, browser, page, external, errors;

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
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
const rowOf = (id) => `#maps-sea-list li[data-map="${id}"]`;
const SEABED_ROW = rowOf("seabed-z7");
const styleFacts = () => page.evaluate(() => {
  const style = window.__maats.map.getStyle();
  return { sources: Object.keys(style.sources), layers: style.layers.map((layer) => layer.id),
    tone: window.__maats.map.getContainer().dataset.tone };
});
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const pressed = () => page.$$eval("#toolbar-right button[data-style]", (buttons) =>
  buttons.filter((one) => one.getAttribute("aria-pressed") === "true").map((one) => one.dataset.style));
const engineSettings = () => page.evaluate(async () => (await (await fetch("/api/state")).json()).settings);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const drawnCount = (layers) => page.evaluate((ids) => window.__maats.map.queryRenderedFeatures({ layers: ids }).length, layers);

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

/** The share of pixels that differ (by more than a little) between two pictures of the same size. */
async function changedShare(first, second) {
  return page.evaluate(async ([a, b]) => {
    const read = async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [one, two] = [await read(a), await read(b)];
    let changed = 0;
    for (let i = 0; i < one.length; i += 4) {
      if (Math.abs(one[i] - two[i]) + Math.abs(one[i + 1] - two[i + 1]) + Math.abs(one[i + 2] - two[i + 2]) > 30) changed++;
    }
    return changed / (one.length / 4);
  }, [first.toString("base64"), second.toString("base64")]);
}

/** Waits until the row's made-up download has moved past `bytes`, in the Downloading step. */
async function downloadedPast(bytes) {
  await until(async () => {
    const job = await page.evaluate(() => window.__maats.bus.latest("maps:job"));
    return job?.state === "running" && job.step === "Downloading" && job.done > bytes;
  }, "the made-up download never moved on");
}

/** Flips a switch of Settings, Display, and waits for the engine to have saved it. */
async function flip(selector, key, value) {
  await openTab("display");
  await page.click(selector);
  await until(async () => (await engineSettings())[key] === value, `${key} was not saved as ${value}`);
  await closePanel();
  await mapSettled(page);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-seabed-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  // The made-up terrain map, installed from the start; the made-up seabed pack, written aside and put in place
  // during the made-up download.
  staging = mkdtempSync(join(tmpdir(), "maats-seabed-pack-"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), staging, "seabed-z7:seabed:4",
    "terrain-z7:terrain:4"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  copyFileSync(join(staging, "terrain-z7.pmtiles"), join(home, "packs", "terrain-z7.pmtiles"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => { window.__notReloaded = true; });
  await page.waitForSelector('#toolbar-right button[data-style="terrain"]', { state: "visible" });
  await goTo(page, SEA_VIEW[0], SEA_VIEW[1], 4);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (const folder of [home, staging]) if (folder) rmSync(folder, { recursive: true, force: true });
});

const before4 = {};
let terrainAlone;

test("a: without a seabed map there is no Seabed button; Display lists it, disabled, and says where to get it", async () => {
  for (const id of STREET_LOOKS) {
    await chooseLook(id);
    before4[id] = await styleFacts();
  }
  await chooseLook("terrain");
  terrainAlone = await styleFacts();
  assert.ok(!terrainAlone.sources.includes("seabed-dem"), "Terrain draws a sea floor without a seabed map");
  await chooseLook("ops");
  assert.ok(await page.isHidden('#toolbar-right button[data-style="seabed"]'));
  // Key 6 does nothing while Seabed is not there.
  await page.mouse.move(683, 400);
  await page.keyboard.press("6");
  await sleep(300);
  assert.equal((await look()).style, "ops");
  await openTab("display");
  const radio = '#settings-style button[data-style="seabed"]';
  assert.ok(await visible(radio) && await page.isDisabled(radio));
  assert.equal(await text("#settings-style-seabed-note"), "Download Seabed in Data → Map library");
  // The switches: the sea floor under Terrain and the depth contours, both on at first.
  assert.equal(await page.getAttribute("#settings-terrain-seabed", "aria-checked"), "true");
  assert.equal(await page.getAttribute("#settings-seabed-contours", "aria-checked"), "true");
  assert.match(await text("#settings-seabed-note"), /Depths are for looking, not for navigation\.$/);
  await shot(page, FOLDER, "a-display-without-seabed", page.locator("#settings-panel"));
  await page.click("#settings-style-seabed-get");
  await page.waitForSelector("#settings-data", { state: "visible" });
  await until(async () => (await page.$$eval("#maps-sea-list li", (rows) => rows.length)) === 2,
    "the sea rows never came");
  assert.equal(await text("#maps-sea-head"), "Sea");
  assert.match(await text("#maps-sea-note"), /^Adds the Seabed look to the map toolbar/);
  assert.ok(await page.isHidden("#maps-later"), "nothing is promised for later");
  assert.deepEqual(await page.$$eval("#maps-sea-list li", (rows) => rows.map((li) => li.dataset.map)),
    ["seabed-z6", "seabed-z7"]);
  assert.equal(await text(`${SEABED_ROW} .map-name`), "Seabed");
  assert.equal(await text(`${rowOf("seabed-z6")} .map-name`), "Seabed, small");
  assert.equal(await text(`${SEABED_ROW} .map-tag`), "Recommended");
  assert.ok(await page.isHidden(`${rowOf("seabed-z6")} .map-tag`));
  // The download's own size (only the parts needed), in Windows' units.
  assert.equal(await text(`${SEABED_ROW} .map-get`), "Download · 3.13 GB");
  assert.equal(await text(`${rowOf("seabed-z6")} .map-get`), "Download · 0.98 GB");
  assert.match(await text(`${SEABED_ROW} .map-about`), /it keeps about 1\.5 GB\.$/);
  assert.equal(await text(`${SEABED_ROW} .map-credit`), "Public domain, credit asked · GEBCO Compilation Group (2026)");
  assert.equal(await text(`${SEABED_ROW} .map-link`), "GEBCO's page");
  assert.match(await text(`${SEABED_ROW} .map-sharp`), /^Sharp to zoom 7 \(/);
  // Depths are for looking: said in each Sea row.
  for (const id of ["seabed-z6", "seabed-z7"]) assert.equal(await text(`${rowOf(id)} .map-note`), NOT_FOR_NAVIGATION);
  // The Geology group has the tectonic plates (tests/window/plates.test.mjs).
  assert.equal(await text("#maps-geology-head"), "Geology");
  assert.equal(await text('#maps-geology-list li[data-map="plates-pb2002"] .map-name'), "Tectonic plates");
  await shot(page, FOLDER, "a-library-sea", page.locator("#settings-panel"));
});

test("b: Pause keeps the download, with a still bar, Resume and Cancel; Cancel throws it away", async () => {
  await openTab("data");
  await page.click(`${SEABED_ROW} .map-get`);
  await page.waitForSelector(`${SEABED_ROW} .map-pause`, { state: "visible" });
  assert.equal(await page.getAttribute(`${SEABED_ROW} .map-pause`, "aria-label"), "Pause the download of Seabed");
  await downloadedPast(400_000_000);
  await shot(page, FOLDER, "b-downloading", page.locator(SEABED_ROW));
  await page.click(`${SEABED_ROW} .map-pause`);
  await until(async () => (await page.getAttribute(SEABED_ROW, "data-state")) === "paused",
    async () => `the row is ${await page.getAttribute(SEABED_ROW, "data-state")}`);
  assert.equal(await text(`${SEABED_ROW} .map-step`), "Paused");
  assert.match(await text(`${SEABED_ROW} .map-words`), /^Paused at \d+(\.\d+)? (MB|GB) of 3\.13 GB\.$/);
  assert.equal(await text(`${SEABED_ROW} .map-said`), "Paused. Press Resume to carry on from here.");
  assert.ok(await visible(`${SEABED_ROW} .map-resume`) && await visible(`${SEABED_ROW} .map-cancel`));
  assert.ok(await page.isHidden(`${SEABED_ROW} .map-pause`) && await page.isHidden(`${SEABED_ROW} .map-get`));
  const still = await page.$eval(`${SEABED_ROW} .map-bar`, (bar) => bar.value / bar.max);
  assert.ok(still > 0.1 && still < 1, `the bar stands at ${still}`);
  assert.equal(await page.evaluate(() => document.activeElement?.classList.contains("map-resume")), true);
  await sleep(1500);
  assert.equal(await page.$eval(`${SEABED_ROW} .map-bar`, (bar) => bar.value / bar.max), still, "the bar moved while paused");
  await shot(page, FOLDER, "b-paused", page.locator(SEABED_ROW));
  assert.notEqual((await page.evaluate(() => window.__maats.bus.latest("maps:job")))?.state, "running");
  await page.click(`${SEABED_ROW} .map-cancel`);
  await page.waitForSelector(`${SEABED_ROW} .map-confirm`, { state: "visible" });
  assert.match(await text(`${SEABED_ROW} .map-ask`),
    /^Cancel\? The \d+(\.\d+)? (MB|GB) already downloaded is thrown away\. A new download starts from zero\.$/);
  await page.click(`${SEABED_ROW} .map-yes`);
  await until(async () => (await page.getAttribute(SEABED_ROW, "data-state")) === "available",
    async () => `the row is ${await page.getAttribute(SEABED_ROW, "data-state")}`);
  assert.equal(await text(`${SEABED_ROW} .map-said`), "Cancelled. Nothing was kept.");
  assert.equal(await text(`${SEABED_ROW} .map-get`), "Download · 3.13 GB");
});

test("c: Resume carries on from where it stopped; the seabed map that arrives brings the Seabed button at once", async () => {
  await openTab("data");
  await page.click(`${SEABED_ROW} .map-get`);
  await page.waitForSelector(`${SEABED_ROW} .map-pause`, { state: "visible" });
  await downloadedPast(800_000_000);
  await page.click(`${SEABED_ROW} .map-pause`);
  await until(async () => (await page.getAttribute(SEABED_ROW, "data-state")) === "paused", "never paused");
  const held = await page.$eval(`${SEABED_ROW} .map-bar`, (bar) => bar.value);
  assert.equal(await page.getAttribute(`${SEABED_ROW} .map-resume`, "aria-label"), "Resume the download of Seabed");
  await page.click(`${SEABED_ROW} .map-resume`);
  await page.waitForSelector(`${SEABED_ROW} .map-pause`, { state: "visible" });
  const job = await page.evaluate(() => window.__maats.bus.latest("maps:job"));
  assert.equal(job.state, "running");
  assert.ok(job.done >= held * 0.9, `it started again at ${job.done}, not near ${held}`);
  await page.evaluate((row) => {
    window.__steps = [];
    const at = document.querySelector(row);
    const note = () => window.__steps.push(`${at.querySelector(".map-step").textContent} ${at.querySelector(".map-words").textContent}`);
    new MutationObserver(note).observe(at.querySelector(".map-progress"), { subtree: true, childList: true, characterData: true });
  }, SEABED_ROW);
  // While the made-up job runs, the made-up seabed map is put in place (as the real job would at "Installing").
  copyFileSync(join(staging, "seabed-z7.pmtiles"), join(home, "packs", "seabed-z7.pmtiles"));
  await until(async () => (await text(`${SEABED_ROW} .map-said`)) === "Installed. The Seabed look is now in the map toolbar.",
    async () => `the row says "${await text(`${SEABED_ROW} .map-said`)}"`, 30000);
  assert.equal(await text(`${SEABED_ROW} .map-get`), "Installed · Remove");
  assert.equal(await text(`${SEABED_ROW} .map-use`), "In use");
  const steps = await page.evaluate(() => window.__steps);
  assert.ok(steps.some((one) => /^Converting… \d+%/.test(one)), steps.join(" | "));
  assert.ok(!steps.some((one) => /^Converting….*\/s/.test(one)), steps.join(" | "));
  await page.waitForSelector('#toolbar-right button[data-style="seabed"]', { state: "visible" });
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  await openTab("display");
  assert.ok(!(await page.isDisabled('#settings-style button[data-style="seabed"]')));
  assert.ok(await page.isHidden("#settings-style-seabed"));
  await closePanel();
});

test("d: the Seabed look: depth colours, shading and contours on the water, the land and names on top", async () => {
  await goTo(page, SEA_VIEW[0], SEA_VIEW[1], 4);
  await chooseLook("ops");
  const ops = await shot(page, FOLDER, "d-ops", page.locator("#map"));
  await page.mouse.move(683, 400);
  await page.keyboard.press(LOOK_KEYS.seabed);
  await until(async () => (await look())?.style === "seabed", "key 6 did not choose Seabed");
  await mapSettled(page);
  const facts = await styleFacts();
  // The terrain map is installed: the Seabed look's land is the terrain's.
  assert.deepEqual([...facts.sources].sort(), ["basemap", "seabed-contours", "seabed-dem", "terrain-dem"]);
  assert.equal(facts.tone, "light");
  assert.deepEqual(await pressed(), ["seabed"]);
  assert.equal((await engineSettings()).map_style, "seabed");
  const at = (id) => facts.layers.indexOf(id);
  assert.ok(at("terrain-hillshade") < at("water") && at("water") < at("seabed-depths"));
  assert.ok(at("seabed-depths") < at("seabed-hillshade") && at("seabed-hillshade") < at("seabed-contours-1000"));
  for (const id of ["boundaries_country", "places_country", "water_label_ocean", "water_river"]) {
    assert.ok(at(id) > at("seabed-hillshade"), `${id} is under the sea floor`);
  }
  assert.ok(at("seabed-contour-labels") < at("water_label_ocean"), "the depths' labels are over the sea's names");
  assert.equal(await page.evaluate(() => window.__maats.map.getSource("seabed-dem").maxzoom), 4);
  const seabed = await shot(page, FOLDER, "d-seabed-z4", page.locator("#map"));
  await shot(page, FOLDER, "d-seabed-window");
  const changed = await changedShare(ops, seabed);
  assert.ok(changed > 0.5, `only ${(changed * 100).toFixed(1)} % of the map changed from Operations`);
  // The depth contours (every 1,000 m at zoom 4), labelled in metres.
  await until(async () => (await drawnCount(["seabed-contours-1000"])) > 0, "no depth contours at zoom 4");
  const labels = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["seabed-contour-labels"] })
    .map((feature) => feature.properties.ele));
  assert.ok(labels.length > 0, "no depth labels");
  for (const ele of labels) assert.ok(ele < 0 && ele % 1000 === 0, `a label of ${ele} m`);
  const lines = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["seabed-contours-1000"] })
    .map((feature) => feature.properties.ele));
  assert.ok(lines.every((ele) => ele < 0), "a line at or above 0 m");
});

test("e: the Depth contours switch takes them away and brings them back at once", async () => {
  await flip("#settings-seabed-contours", "seabed_contours", false);
  let facts = await styleFacts();
  assert.ok(!facts.sources.includes("seabed-contours"));
  assert.ok(!facts.layers.some((id) => id.startsWith("seabed-contour")));
  assert.ok(facts.layers.includes("seabed-depths"));
  await shot(page, FOLDER, "e-no-contours", page.locator("#map"));
  await flip("#settings-seabed-contours", "seabed_contours", true);
  facts = await styleFacts();
  assert.ok(facts.sources.includes("seabed-contours"));
  await until(async () => (await drawnCount(["seabed-contours-1000"])) > 0, "the contours did not come back");
});

test("f: the Terrain look draws the sea floor beneath its land; its switch takes it away", async () => {
  await chooseLook("terrain");
  let facts = await styleFacts();
  assert.deepEqual([...facts.sources].sort(), ["basemap", "seabed-dem", "terrain-contours", "terrain-dem"]);
  const at = (id) => facts.layers.indexOf(id);
  assert.ok(at("terrain-hillshade") < at("water") && at("water") < at("seabed-depths"));
  assert.ok(at("seabed-hillshade") < at("boundaries_country"));
  assert.ok(!facts.layers.some((id) => id.startsWith("seabed-contour")), "depth contours belong to the Seabed look");
  const withSea = await shot(page, FOLDER, "f-terrain-with-sea", page.locator("#map"));
  await flip("#settings-terrain-seabed", "terrain_seabed", false);
  facts = await styleFacts();
  assert.deepEqual(facts, terrainAlone, "Terrain without its sea floor is not what it was");
  const without = await shot(page, FOLDER, "f-terrain-without-sea", page.locator("#map"));
  assert.ok((await changedShare(withSea, without)) > 0.3, "the sea floor made no difference to Terrain");
  await flip("#settings-terrain-seabed", "terrain_seabed", true);
  assert.ok((await styleFacts()).sources.includes("seabed-dem"));
});

test("g: the credits follow what is drawn: GEBCO, not for navigation, while the sea floor is", async () => {
  const kept = '#credits-kept [data-credit="seabed"]';
  // Terrain with its sea floor.
  await until(() => page.isVisible(kept), "no sea floor credit in the strip with Terrain");
  await chooseLook("seabed");
  await until(() => page.isVisible(kept), "no sea floor credit in the strip");
  assert.equal(await text(kept), "Sea floor: GEBCO");
  assert.equal(await page.getAttribute(`${kept} a`, "href"), "https://doi.org/10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa");
  // The Seabed look's land is the terrain's: Mapterhorn is credited too.
  assert.ok(await page.isVisible('#credits-kept [data-credit="terrain"]'));
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  const mapLines = await page.$$eval('#credits-list section[data-group="map"] .credit-line', (lines) =>
    lines.map((line) => line.textContent.replace(/\s+/g, " ").trim()));
  assert.ok(mapLines.some((line) => line.startsWith(GEBCO)), mapLines.join(" | "));
  assert.ok(mapLines.some((line) => line.startsWith(NOT_FOR_NAVIGATION)), mapLines.join(" | "));
  assert.ok(!mapLines.some((line) => /endorse/i.test(line)));
  await shot(page, FOLDER, "g-credits", page.locator("#credits-panel"));
  await page.click("#credits-close");
  await chooseLook("ops");
  await until(async () => !(await page.isVisible(kept)), "the sea floor credit stayed with Operations");
});

test("h: Operations is what it was before any seabed map", async () => {
  for (const id of STREET_LOOKS) {
    await chooseLook(id);
    assert.deepEqual(await styleFacts(), before4[id], `${id} changed`);
  }
});

test("i: the seabed map removed while Seabed is chosen: Operations is drawn, and that is said once", async () => {
  await chooseLook("seabed");
  await openTab("data");
  await page.click(`${SEABED_ROW} .map-get`);
  await page.waitForSelector(`${SEABED_ROW} .map-confirm`, { state: "visible" });
  assert.match(await text(`${SEABED_ROW} .map-ask`), new RegExp("^Remove Seabed \\(\\d[\\d.]* (KB|MB)\\)\\? You can download it "
    + "again later\\. The Seabed look, and the sea floor under Terrain, go with it\\.$"));
  await page.click(`${SEABED_ROW} .map-yes`);
  await until(async () => /^Removed\. /.test(await text(`${SEABED_ROW} .map-said`)),
    async () => `the row says "${await text(`${SEABED_ROW} .map-said`)}"`);
  await closePanel();
  await until(async () => (await look())?.style === "ops", async () => `the map draws ${JSON.stringify(await look())}`);
  assert.equal((await look()).fellBack, true);
  await page.waitForSelector('#toolbar-right button[data-style="seabed"]', { state: "hidden" });
  await until(async () => (await text("#style-said")) === FALLBACK, async () => `the toolbar says "${await text("#style-said")}"`);
  // The choice is kept: Seabed again once its map is back.
  assert.equal((await engineSettings()).map_style, "seabed");
  // Terrain is as it was without a seabed map.
  await chooseLook("terrain");
  assert.deepEqual(await styleFacts(), terrainAlone);
});

test("j: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
