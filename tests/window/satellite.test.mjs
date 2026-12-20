// The Satellite look in the window (docs/ARCHITECTURE.md, "Satellite (Map
// library)"): the real page in headless Edge against the real engine with
// --source fake, in a scratch data folder of its own. Into it go a COPY of the
// test pack's fonts, symbols and small street map (world-z5); the made-up
// satellite pack (tests/helpers/tinypacks.py: 512-pixel PNG tiles of a plain
// made-up land colour and sea colour round a made-up point, the open sea only
// to zoom 8 as in the real file) is written beside it and put in place by the
// test while the made-up download runs, as the real job would. Nothing is
// ever downloaded. The folders are deleted at the end; nothing is written to
// tests/data.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/satellite.test.mjs
//
// Screenshots go to tests/artifacts/satellite/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "satellite";
const VIEWPORT = { width: 1366, height: 768 };
const FALLBACK = "The Satellite map is not installed: showing Operations.";
const FULL_CREDIT = "Imagery: VersaTiles (versatiles.org/sources) · Contains modified Copernicus Sentinel data "
  + "(Sentinel-2 Global Mosaic, CC BY 4.0) · NASA Earth Observatory (Blue Marble)";
const STRIP_CREDIT = "Contains modified Copernicus Sentinel data · VersaTiles · NASA";
/** The made-up pack's colours and point (tests/helpers/tinypacks.py SAT_LAND, SAT_SEA, SAT_POINT). */
const LAND = [52, 110, 60];
const SEA = [14, 44, 92];
const POINT = [8.5, 46.5];
/** The Light street map's water and the photos' dark ground (window/src/styles/satellite.ts). */
const LIGHT_WATER = [128, 222, 234];
const GROUND = [11, 26, 43];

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
const rowOf = (id) => `#maps-satellite-list li[data-map="${id}"]`;
const ROW = rowOf("satellite-z10");
const SMALL_ROW = rowOf("satellite-z9");
const styleFacts = () => page.evaluate(() => {
  const style = window.__maats.map.getStyle();
  return { sources: Object.keys(style.sources), layers: style.layers.map((layer) => layer.id),
    tone: window.__maats.map.getContainer().dataset.tone };
});
const tone = () => page.evaluate(() => window.__maats.map.getContainer().dataset.tone);
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const pressed = () => page.$$eval("#toolbar-right button[data-style]", (buttons) =>
  buttons.filter((one) => one.getAttribute("aria-pressed") === "true").map((one) => one.dataset.style));
const engineSettings = () => page.evaluate(async () => (await (await fetch("/api/state")).json()).settings);
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const apart = (a, b) => Math.max(...a.map((value, i) => Math.abs(value - b[i])));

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

/** Waits until the row's made-up download has moved past `bytes`, in the Downloading step. */
async function downloadedPast(bytes) {
  await until(async () => {
    const job = await page.evaluate(() => window.__maats.bus.latest("maps:job"));
    return job?.state === "running" && job.step === "Downloading" && job.done > bytes;
  }, "the made-up download never moved on");
}

/** The map's own layers alone: the names, borders and everything drawn over the map hidden (true) or shown again. */
const picturesOnly = (only) => page.evaluate((only) => {
  const { map } = window.__maats;
  for (const id of map.getLayersOrder()) {
    const layer = map.getLayer(id);
    if (layer.type === "symbol" || layer.type === "line") map.setLayoutProperty(id, "visibility", only ? "none" : "visible");
  }
  document.querySelectorAll("#map canvas:not(.maplibregl-canvas)").forEach((canvas) => {
    canvas.style.visibility = only ? "hidden" : "";
  });
}, only);

/** The map's colour at places [lon, lat]: the median of each channel over 5 x 5 pixels round each. */
async function coloursAt(places) {
  await mapSettled(page);
  const png = await page.locator("#map").screenshot();
  return page.evaluate(async ([base64, places]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    const { map } = window.__maats;
    return places.map(([lon, lat]) => {
      const { x, y } = map.project([lon, lat]);
      const data = context.getImageData(Math.round(x) - 2, Math.round(y) - 2, 5, 5).data;
      const median = (offset) => Array.from({ length: 25 }, (_, k) => data[k * 4 + offset]).sort((a, b) => a - b)[12];
      return [median(0), median(1), median(2)];
    });
  }, [png.toString("base64"), places]);
}

/** The middle of a tile of zoom `z`: of the one holding [lon, lat], moved `dx` tiles east. */
function tileMiddle(z, [lon, lat], dx = 0) {
  const side = 2 ** z;
  const x = Math.floor((lon + 180) / 360 * side) + dx;
  const y = Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * side);
  const middleLon = (x + 0.5) / side * 360 - 180;
  const middleLat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (y + 0.5) / side))) * 180 / Math.PI;
  return [middleLon, middleLat];
}

/** The paint of a style layer, as the map has it now. */
const paintOf = (id, key) => page.evaluate(([id, key]) => window.__maats.map.getPaintProperty(id, key), [id, key]);

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-satellite-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  // The made-up satellite pack, written aside and put in place during the made-up download.
  staging = mkdtempSync(join(tmpdir(), "maats-satellite-pack-"));
  tinyPacks(staging, "satellite-z10:satellite:10");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => { window.__notReloaded = true; });
  await mapSettled(page);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (const folder of [home, staging]) if (folder) rmSync(folder, { recursive: true, force: true });
});

test("a: without a satellite map there is no Satellite button; Display lists it, disabled; the library offers two", async () => {
  assert.ok(await page.isHidden('#toolbar-right button[data-style="satellite"]'));
  // The removed looks are nowhere to be chosen.
  for (const id of ["dark", "light", "neon"]) {
    assert.equal(await page.locator(`[data-style="${id}"]`).count(), 0, `a ${id} button is still there`);
  }
  assert.deepEqual(await page.$$eval("#toolbar-right button[data-style]", (buttons) => buttons.map((one) => one.dataset.style)),
    ["ops", "satellite", "terrain", "seabed"]);
  assert.equal(await page.getAttribute('#toolbar-right button[data-style="satellite"]', "data-keys"), LOOK_KEYS.satellite);
  // Key 2 does nothing while Satellite is not there; nor do 3 and 4 (the old Light and Neon).
  await page.mouse.move(683, 400);
  for (const key of ["2", "3", "4"]) {
    await page.keyboard.press(key);
    await sleep(300);
    assert.equal((await look()).style, "ops", `key ${key}`);
  }
  await openTab("display");
  const radio = '#settings-style button[data-style="satellite"]';
  assert.ok(await visible(radio) && await page.isDisabled(radio));
  assert.equal(await text("#settings-style-satellite-note"), "Download Satellite in Data → Map library");
  assert.equal(await text("#settings-style-satellite-get"), "Open the Map library");
  assert.deepEqual(await page.$$eval("#settings-style button[data-style]", (buttons) => buttons.map((one) => one.dataset.style)),
    ["ops", "satellite", "terrain", "seabed"]);
  await shot(page, FOLDER, "a-display-without-satellite", page.locator("#settings-panel"));
  await page.click("#settings-style-satellite-get");
  await page.waitForSelector("#settings-data", { state: "visible" });
  await until(async () => (await page.$$eval("#maps-satellite-list li", (rows) => rows.length)) === 2,
    "the satellite rows never came");
  // The group comes right after the street maps.
  assert.deepEqual(await page.$$eval("#settings-maps .maps-group[data-group]", (groups) => groups.map((one) => one.dataset.group)),
    ["street", "satellite", "landscape", "sea", "geology"]);
  assert.equal(await text("#maps-satellite-head"), "Satellite");
  assert.match(await text("#maps-satellite-note"), /^Adds the Satellite look to the map toolbar: photos of the earth from space\./);
  assert.match(await text("#maps-satellite-note"), /it needs about twice its size free on the disk\.$/);
  assert.deepEqual(await page.$$eval("#maps-satellite-list li", (rows) => rows.map((li) => li.dataset.map)),
    ["satellite-z9", "satellite-z10"]);
  assert.equal(await text(`${SMALL_ROW} .map-name`), "Satellite, small");
  assert.equal(await text(`${ROW} .map-name`), "Satellite");
  assert.equal(await text(`${ROW} .map-tag`), "Recommended");
  assert.ok(await page.isHidden(`${SMALL_ROW} .map-tag`));
  // The download's own size, in Windows' units (2,849,654,091 and 9,120,145,963 bytes).
  assert.equal(await text(`${SMALL_ROW} .map-get`), "Download · 2.65 GB");
  assert.equal(await text(`${ROW} .map-get`), "Download · 8.49 GB");
  assert.equal(await text(`${ROW} .map-sharp`), "Sharp to zoom 10 (a region or a large city)");
  assert.equal(await text(`${SMALL_ROW} .map-sharp`), "Sharp to zoom 9 (countries and regions)");
  assert.match(await text(`${ROW} .map-about`), /^Photos of the whole earth from space, sharp to zoom 10\./);
  assert.equal(await text(`${ROW} .map-credit`), "Open data (CC BY 4.0 and public domain), credit required · "
    + "VersaTiles; contains modified Copernicus Sentinel data; NASA Earth Observatory");
  assert.equal(await text(`${ROW} .map-link`), "VersaTiles' page");
  assert.equal(await page.getAttribute(`${ROW} .map-link`, "aria-label"), "VersaTiles' page, for Satellite");
  // The made-up free space of --source fake (never this PC's disk), and the rule for every map.
  assert.match(await text("#maps-top"), / · 1\.81 TB free on this disk$/);
  assert.match(await text("#maps-rule"), /^A download needs room for itself, and for some maps about the same again while the map is made, plus 4\.65 GB to stay free\./);
  await shot(page, FOLDER, "a-library-satellite", page.locator("#settings-panel"));
});

test("b: the made-up download pauses and resumes, then ends; nothing is written", async () => {
  await openTab("data");
  await page.click(`${ROW} .map-get`);
  await page.waitForSelector(`${ROW} .map-pause`, { state: "visible" });
  assert.equal(await page.getAttribute(`${ROW} .map-pause`, "aria-label"), "Pause the download of Satellite");
  await downloadedPast(1_000_000_000);
  await page.click(`${ROW} .map-pause`);
  await until(async () => (await page.getAttribute(ROW, "data-state")) === "paused",
    async () => `the row is ${await page.getAttribute(ROW, "data-state")}`);
  assert.match(await text(`${ROW} .map-words`), /^Paused at \d+(\.\d+)? (MB|GB) of 8\.49 GB\.$/);
  const held = await page.$eval(`${ROW} .map-bar`, (bar) => bar.value);
  await page.click(`${ROW} .map-resume`);
  await page.waitForSelector(`${ROW} .map-pause`, { state: "visible" });
  const job = await page.evaluate(() => window.__maats.bus.latest("maps:job"));
  assert.ok(job.done >= held * 0.9, `it started again at ${job.done}, not near ${held}`);
  await until(async () => (await page.getAttribute(ROW, "data-state")) === "available",
    async () => `the row is ${await page.getAttribute(ROW, "data-state")}`, 40000);
  assert.equal(await text(`${ROW} .map-said`), "Made-up download: nothing was downloaded.");
  assert.deepEqual(readdirSync(join(home, "packs")).filter((name) => name.startsWith("satellite")), []);
  assert.ok(await page.isHidden('#toolbar-right button[data-style="satellite"]'));
});

test("c: the satellite map that arrives brings the button at once; key 2 chooses it; photos under names and borders", async () => {
  await openTab("data");
  await page.click(`${ROW} .map-get`);
  await page.waitForSelector(`${ROW} .map-pause`, { state: "visible" });
  // While the made-up job runs, the made-up satellite map is put in place (as the real job would at "Installing").
  copyFileSync(join(staging, "satellite-z10.pmtiles"), join(home, "packs", "satellite-z10.pmtiles"));
  await until(async () => (await text(`${ROW} .map-said`)) === "Installed. The Satellite look is now in the map toolbar.",
    async () => `the row says "${await text(`${ROW} .map-said`)}"`, 40000);
  assert.equal(await text(`${ROW} .map-use`), "In use");
  await page.waitForSelector('#toolbar-right button[data-style="satellite"]', { state: "visible" });
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  await openTab("display");
  assert.ok(!(await page.isDisabled('#settings-style button[data-style="satellite"]')));
  assert.ok(await page.isHidden("#settings-style-satellite"));
  await closePanel();
  await goTo(page, POINT[0], POINT[1], 5);
  await page.mouse.move(683, 400);
  await page.keyboard.press(LOOK_KEYS.satellite);
  await until(async () => (await look())?.style === "satellite", "key 2 did not choose Satellite");
  await mapSettled(page);
  assert.deepEqual(await pressed(), ["satellite"]);
  await until(async () => (await engineSettings()).map_style === "satellite", "Satellite was not saved");
  const facts = await styleFacts();
  assert.deepEqual(facts.sources.filter((id) => ["basemap", "satellite", "satellite-sea"].includes(id)),
    ["basemap", "satellite", "satellite-sea"]);
  assert.equal(facts.tone, "dark");
  assert.equal(await page.evaluate(() => document.getElementById("map").dataset.look), "satellite");
  const at = (id) => facts.layers.indexOf(id);
  assert.ok(at("water") < at("satellite-sea") && at("satellite-sea") < at("satellite"));
  for (const id of ["boundaries_country", "places_country", "places_locality", "water_label_ocean"]) {
    assert.ok(at(id) > at("satellite"), `${id} is under the photos`);
  }
  await shot(page, FOLDER, "c-satellite-z5", page.locator("#map"));
  await shot(page, FOLDER, "c-satellite-window");
  // The made-up land: its photo's own colour.
  await picturesOnly(true);
  const [land] = await coloursAt([POINT]);
  await picturesOnly(false);
  assert.ok(apart(land, LAND) <= 8, `the land is ${land}, not ${LAND}`);
  // The credits: the strip's short words, linked, the full line in its tooltip and the panel.
  const kept = '#credits-kept [data-credit="satellite"]';
  await until(() => page.isVisible(kept), "no satellite credit in the strip");
  assert.equal(await text(kept), STRIP_CREDIT);
  assert.equal(await page.getAttribute(`${kept} a`, "href"), "https://versatiles.org/sources/");
  assert.ok(await page.isVisible('#credits-kept [data-credit="map"]'), "the street map's credit went");
  // The bottom strip still fits on one line at 1366 x 768.
  const strip = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const keptBox = box("#credits-kept");
    return { stripH: box("#strip-bottom").height, keptH: keptBox.height, keptRight: keptBox.right,
      stripRight: box("#strip-bottom").right, lines: [...document.querySelectorAll("#credits-kept > *")]
        .map((one) => one.getBoundingClientRect().top) };
  });
  assert.ok(strip.keptRight <= strip.stripRight + 0.5, `the credits run out of the strip: ${JSON.stringify(strip)}`);
  assert.ok(Math.max(...strip.lines) - Math.min(...strip.lines) < 2, `the credits wrap: ${JSON.stringify(strip)}`);
  await shot(page, FOLDER, "c-strip", page.locator("#strip-bottom"));
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  const mapLines = await page.$$eval('#credits-list section[data-group="map"] .credit-line', (lines) =>
    lines.map((line) => line.textContent.replace(/\s+/g, " ").trim()));
  assert.ok(mapLines.some((line) => line.startsWith(FULL_CREDIT) && line.includes("versatiles.org/sources")),
    mapLines.join(" | "));
  assert.ok(mapLines.some((line) => line.startsWith("© OpenStreetMap contributors")), mapLines.join(" | "));
  await shot(page, FOLDER, "c-credits", page.locator("#credits-panel"));
  await page.click("#credits-close");
});

test("d: the open sea at zoom 10 is the photos' own sea (their zoom-8 tiles), not the street map's water", async () => {
  // The middle of the zoom-8 tile west of the land's: the file has no zoom 9 or 10 tile there.
  const sea = tileMiddle(8, POINT, -1);
  await goTo(page, sea[0], sea[1], 10);
  await picturesOnly(true);
  const [colour] = await coloursAt([sea]);
  await shot(page, FOLDER, "d-open-sea-z10", page.locator("#map"));
  await picturesOnly(false);
  assert.ok(apart(colour, SEA) <= 8, `the open sea at zoom 10 is ${colour}, not ${SEA}`);
  assert.ok(apart(colour, LIGHT_WATER) > 40 && apart(colour, GROUND) > 20, `${colour}`);
});

test("e: the fade: names white on dark to 10.75, the Light colours from it; no photo at 12; dark again at 5", async () => {
  const centre = tileMiddle(10, POINT);
  // The names: white on a dark halo, then the Light street layers' own, in one move at 10.75 (text and halo together).
  const ink = await paintOf("places_locality", "text-color");
  const halo = await paintOf("places_locality", "text-halo-color");
  assert.deepEqual(ink, ["step", ["zoom"], "#ffffff", 10.75, "#5c5c5c"]);
  assert.deepEqual(halo, ["step", ["zoom"], "rgba(0, 0, 0, 0.75)", 10.75, "#e0e0e0"]);
  await goTo(page, centre[0], centre[1], 10.74);
  assert.equal(await tone(), "dark");
  await goTo(page, centre[0], centre[1], 10.76);
  assert.equal(await tone(), "light", "the ships' and planes' ink did not follow the zoom");
  // At the middle of the fade the land is between the photo's colour and the street map's.
  await goTo(page, centre[0], centre[1], 10.75);
  await picturesOnly(true);
  const [half] = await coloursAt([centre]);
  await shot(page, FOLDER, "e-z10.75-fading", page.locator("#map"));
  await picturesOnly(false);
  await goTo(page, centre[0], centre[1], 12);
  await picturesOnly(true);
  const [street] = await coloursAt([centre]);
  await shot(page, FOLDER, "e-z12-street", page.locator("#map"));
  await picturesOnly(false);
  assert.equal(await tone(), "light");
  assert.ok(apart(street, LAND) > 40, `the photo is still drawn at 12: ${street}`);
  assert.ok(apart(half, LAND) > 8 && apart(half, street) > 8, `half way: ${half} (land ${LAND}, street ${street})`);
  await goTo(page, POINT[0], POINT[1], 5);
  assert.equal(await tone(), "dark");
});

test("f: on the globe the Satellite look keeps the ball, its air and its space", async () => {
  await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "globe", "no ball");
  await goTo(page, 10, 30, 1.6);
  const facts = await page.evaluate(() => ({
    blend: window.__maats.map.getSky()?.["atmosphere-blend"], look: document.getElementById("map").dataset.look,
    background: getComputedStyle(document.getElementById("map")).backgroundImage,
  }));
  assert.equal(facts.look, "satellite");
  assert.equal(facts.blend[4], 0.5);
  assert.ok(facts.background.includes("rgb(3, 7, 13)"), facts.background);
  await shot(page, FOLDER, "f-globe", page.locator("#map"));
  await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "mercator", "still a ball");
  await mapSettled(page);
});

test("g: the satellite map removed while Satellite is chosen: Operations is drawn, and that is said once", async () => {
  assert.equal((await look()).style, "satellite");
  await openTab("data");
  await page.click(`${ROW} .map-get`);
  await page.waitForSelector(`${ROW} .map-confirm`, { state: "visible" });
  assert.match(await text(`${ROW} .map-ask`), new RegExp("^Remove Satellite \\(\\d[\\d.]* (KB|MB)\\)\\? You can download it "
    + "again later\\. The Satellite look goes with it\\.$"));
  await page.click(`${ROW} .map-yes`);
  await until(async () => /^Removed\. /.test(await text(`${ROW} .map-said`)),
    async () => `the row says "${await text(`${ROW} .map-said`)}"`);
  await closePanel();
  await until(async () => (await look())?.style === "ops", async () => `the map draws ${JSON.stringify(await look())}`);
  assert.equal((await look()).fellBack, true);
  await page.waitForSelector('#toolbar-right button[data-style="satellite"]', { state: "hidden" });
  await until(async () => (await text("#style-said")) === FALLBACK, async () => `the toolbar says "${await text("#style-said")}"`);
  assert.equal(await tone(), "dark");
  assert.ok(!(await page.isVisible('#credits-kept [data-credit="satellite"]')), "the satellite credit stayed");
  // The choice is kept: Satellite again once its map is back.
  assert.equal((await engineSettings()).map_style, "satellite");
});

test("h: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
