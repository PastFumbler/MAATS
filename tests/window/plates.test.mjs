// The tectonic plates in the window (docs/ARCHITECTURE.md, "Tectonic plates
// (Map library)"): the real page in headless Edge against the real engine with
// --source fake, in a scratch data folder of its own. Into it go a COPY of the
// test pack's fonts, symbols and small street map (world-z5); the made-up
// plates file (tests/helpers/tinypacks.py: a few made-up boundary lines of
// each kind and two made-up plates' names) is written beside it and put in
// place by the test while the made-up download runs, as the real job would.
// Nothing is ever downloaded. The folders are deleted at the end; nothing is
// written to tests/data.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/plates/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, goTo, launchBrowser, mapSettled, openPage, PYTHON, ROOT, shot, sleep, startTestEngine, stopEngine, TEST_HOME,
  tinyPacks,
} from "./harness.mjs";

const FOLDER = "plates";
const VIEWPORT = { width: 1366, height: 768 };
// Operations, and Satellite (a tiny made-up satellite map): the Dark, Light and Neon looks were taken out in 0.3.26.
const STREET_LOOKS = ["ops", "satellite"];
const ROW = '#maps-geology-list li[data-map="plates-pb2002"]';
const NEED = "Needs the Tectonic plates map: download it in Data → Map library.";
const CREDIT = "Plate boundaries: Bird (2003), data by Hugo Ahlenius, Nordpil and Peter Bird, ODC-By 1.0";
const LINES = ["plates-convergent", "plates-transform", "plates-ridge", "plates-trench", "plates-teeth"];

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
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const probe = () => page.evaluate(() => window.__maats.plates());
const engineSettings = () => page.evaluate(async () => (await (await fetch("/api/state")).json()).settings);
const drawn = (layers) => page.evaluate((ids) => window.__maats.map.queryRenderedFeatures({ layers: ids })
  .map((feature) => feature.properties.kind), layers);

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

async function pressE() {
  await page.mouse.move(683, 400);
  await page.keyboard.press("e");
}

/** The plates' layers lie in their order, under every name of the map (and the hazards' areas, the airports). */
function assertUnderNames(order, where) {
  const at = LINES.map((id) => order[id]).concat(order["plates-names"]);
  assert.ok(at.every((one) => one >= 0), `${where}: not every layer is in the map: ${JSON.stringify(order)}`);
  assert.deepEqual(at, [...at].sort((a, b) => a - b), `${where}: the layers are out of order`);
  assert.ok(order["plates-names"] < order.firstName, `${where}: the plates are over the map's names`);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-plates-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10");
  staging = mkdtempSync(join(tmpdir(), "maats-plates-file-"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), staging, "plates-pb2002:plates:0"],
    { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 20, 10, 1.5);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  for (const folder of [home, staging]) if (folder) rmSync(folder, { recursive: true, force: true });
});

test("a: off at first; without the plates map, E says where to get it and nothing is drawn", async () => {
  assert.equal((await engineSettings()).plates, false);
  await openTab("display");
  assert.equal(await text("#settings-plates-label"), "Tectonic plates");
  assert.equal(await page.getAttribute("#settings-plates-switch", "aria-checked"), "false");
  assert.equal(await page.getAttribute("#settings-plates-switch", "aria-keyshortcuts"), "E");
  assert.match(await text("#settings-plates-words"), /^Where the earth's plates meet: spreading ridges \(solid red\)/);
  assert.equal(await text("#settings-plates-state"), "");
  assert.ok(await page.isHidden("#settings-plates-get"));
  await closePanel();
  await pressE();
  await until(async () => (await engineSettings()).plates === true, "E did not turn the plates on");
  await until(async () => (await text("#style-said")) === NEED, async () => `the toolbar says "${await text("#style-said")}"`);
  const seen = await probe();
  assert.equal(seen.on, true);
  assert.equal(seen.installed, false);
  assert.equal(seen.url, null);
  assert.ok(LINES.every((id) => seen.order[id] === -1), "layers without a plates map");
  // Switched on but not installed: nothing is drawn, so nothing is credited.
  assert.ok(await page.isHidden('#credits-kept [data-credit="plates"]'), "a plates credit without the plates map");
  await openTab("display");
  assert.equal(await page.getAttribute("#settings-plates-switch", "aria-checked"), "true");
  assert.equal(await text("#settings-plates-state"), NEED);
  assert.ok(await page.isVisible("#settings-plates-get"));
  await shot(page, FOLDER, "a-display-without-plates", page.locator("#settings-panel"));
  // "Open the Map library": the Data tab, with the Geology group.
  await page.click("#settings-plates-get");
  await page.waitForSelector("#settings-data", { state: "visible" });
  await until(() => page.isVisible(ROW), "no plates row");
  assert.equal(await text("#maps-geology-head"), "Geology");
  assert.match(await text("#maps-geology-note"), /^Adds the Tectonic plates switch/);
  assert.equal(await text(`${ROW} .map-name`), "Tectonic plates");
  assert.match(await text(`${ROW} .map-get`), /^Download · \d+ KB$/);
  assert.equal(await text(`${ROW} .map-credit`),
    "Open data (ODC-By 1.0), credit required · Bird (2003); Hugo Ahlenius, Nordpil and Peter Bird");
  assert.equal(await text(`${ROW} .map-link`), "Nordpil's page");
  assert.ok(await page.isHidden(`${ROW} .map-note`), "depths are not the plates' business");
  await shot(page, FOLDER, "a-library-geology", page.locator("#settings-panel"));
});

test("b: the plates map downloaded while the switch is on: drawn at once, without a new style", async () => {
  await page.evaluate(() => { window.__styles = 0; window.__maats.map.on("style.load", () => { window.__styles++; }); });
  await page.click(`${ROW} .map-get`);
  await page.waitForSelector(`${ROW} .map-progress`, { state: "visible" });
  assert.ok(await page.isHidden(`${ROW} .map-pause`), "the plates are a small download: Cancel only");
  copyFileSync(join(staging, "plates-pb2002.geojson"), join(home, "packs", "plates-pb2002.geojson"));
  await until(async () => (await text(`${ROW} .map-said`)) === "Installed. Turn on Tectonic plates in Settings, Display (or press E).",
    async () => `the row says "${await text(`${ROW} .map-said`)}"`, 30000);
  await closePanel();
  await until(async () => (await probe()).url !== null, "the plates were not drawn");
  const seen = await probe();
  assert.match(seen.url, /\/packs\/plates-pb2002\.geojson\?v=\d+$/);
  assertUnderNames(seen.order, "ops");
  assert.equal(await page.evaluate(() => window.__styles), 0, "a new style was built for the plates");
  await mapSettled(page);
  await until(async () => (await drawn(LINES)).length > 0, "no boundary drawn");
  const kinds = new Set(await drawn(LINES));
  for (const kind of ["ridge", "trench", "transform", "convergent"]) assert.ok(kinds.has(kind), `no ${kind} drawn`);
  // The plates' names at the low zooms.
  const names = await page.evaluate(() => window.__maats.map.queryRenderedFeatures({ layers: ["plates-names"] })
    .map((feature) => feature.properties.name));
  assert.ok(names.includes("Made-up East Plate") || names.includes("Made-up West Plate"), names.join(", "));
  await shot(page, FOLDER, "b-plates-ops");
  await openTab("display");
  assert.equal(await text("#settings-plates-state"), "");
  assert.ok(await page.isHidden("#settings-plates-get"));
  await closePanel();
});

test("c: over every look, under its names; the names are gone past zoom 5", async () => {
  for (const id of STREET_LOOKS) {
    await chooseLook(id);
    assertUnderNames((await probe()).order, id);
    await until(async () => (await drawn(LINES)).length > 0, `no boundary drawn on ${id}`);
  }
  await shot(page, FOLDER, "c-plates-satellite", page.locator("#map"));
  await chooseLook("ops");
  await goTo(page, 142, 38, 6);
  await mapSettled(page);
  await until(async () => (await drawn(["plates-trench"])).length > 0, "no trench at zoom 6");
  assert.equal((await drawn(["plates-names"])).length, 0, "the plates' names at zoom 6");
  await shot(page, FOLDER, "c-trench-z6", page.locator("#map"));
  await goTo(page, 20, 10, 1.5);
});

test("d: the credit is in sight while the plates are drawn, and in the credits panel", async () => {
  const kept = '#credits-kept [data-credit="plates"]';
  await until(() => page.isVisible(kept), "no plates credit in the strip");
  assert.equal(await text(kept), "Plates: Bird (2003)");
  assert.equal(await page.getAttribute(`${kept} a`, "href"), "https://github.com/fraxen/tectonicplates");
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  const mapLines = await page.$$eval('#credits-list section[data-group="map"] .credit-line', (lines) =>
    lines.map((line) => line.textContent.replace(/\s+/g, " ").trim()));
  assert.ok(mapLines.some((line) => line.startsWith(CREDIT)), mapLines.join(" | "));
  await shot(page, FOLDER, "d-credits", page.locator("#credits-panel"));
  await page.click("#credits-close");
});

test("e: E turns them off at once: nothing drawn, the credit gone, the choice saved", async () => {
  await pressE();
  await until(async () => (await engineSettings()).plates === false, "E did not turn the plates off");
  await until(async () => (await probe()).url === null, "the plates are still drawn");
  assert.equal(await text("#style-said"), "Tectonic plates off");
  const style = await page.evaluate(() => window.__maats.map.getStyle());
  assert.ok(!("plates" in style.sources));
  assert.ok(!style.layers.some((layer) => layer.id.startsWith("plates-")));
  await until(async () => !(await page.isVisible('#credits-kept [data-credit="plates"]')), "the credit stayed");
  // The switch in Display turns them on again.
  await openTab("display");
  await page.click("#settings-plates-switch");
  await until(async () => (await engineSettings()).plates === true, "the switch did not save");
  await closePanel();
  await until(async () => (await probe()).url !== null, "the switch did not draw the plates");
});

test("f: the plates map removed while they are on: taken away, and Display says where to get it", async () => {
  await openTab("data");
  await page.click(`${ROW} .map-get`);
  await page.waitForSelector(`${ROW} .map-confirm`, { state: "visible" });
  assert.match(await text(`${ROW} .map-ask`),
    /^Remove Tectonic plates \(\d[\d.]* KB\)\? You can download it again later\. The Tectonic plates switch goes with it\.$/);
  await page.click(`${ROW} .map-yes`);
  await until(async () => /^Removed\. /.test(await text(`${ROW} .map-said`)),
    async () => `the row says "${await text(`${ROW} .map-said`)}"`);
  await until(async () => (await probe()).url === null, "the plates are still drawn");
  await openTab("display");
  assert.equal(await text("#settings-plates-state"), NEED);
  await closePanel();
  // Still switched on, but nothing is drawn: no credit in the strip, nor in the credits panel.
  await until(async () => !(await page.isVisible('#credits-kept [data-credit="plates"]')),
    "the credit stayed without the plates map");
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  const mapLines = await page.$$eval('#credits-list section[data-group="map"] .credit-line', (lines) =>
    lines.map((line) => line.textContent.replace(/\s+/g, " ").trim()));
  assert.ok(!mapLines.some((line) => line.startsWith(CREDIT)), mapLines.join(" | "));
  await page.click("#credits-close");
});

test("g: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
