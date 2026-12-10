// The Map library in the window (docs/ARCHITECTURE.md, "Map library"): the
// real page in headless Edge against the real engine with --source fake, in a
// scratch data folder of its own. Into it go a COPY of the test pack's fonts
// and symbols and of the small test map (world-z5, which is not one of the
// library's maps), plus tiny made-up packs (tests/helpers/tinypacks.py): a
// picture map deeper than the street map, and later a made-up "Street level"
// map. Nothing is ever downloaded: the made-up job writes nothing, and the
// test itself puts the made-up map in place while that job runs, to see the
// page take a map that arrives without a reload. The folder is deleted at the
// end; nothing is written to tests/data.
//
// POST /api/open is answered by the test (204), so that no browser tab opens
// on this PC; the body the page sent is checked.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/maplib/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, mapSettled, openPage, PYTHON, ROOT, shot, sleep, slidesSettled, startTestEngine, stopEngine,
  TEST_HOME,
} from "./harness.mjs";

const FOLDER = "maplib";
const VIEWPORT = { width: 1366, height: 768 };
const ROWS = ["world-z8", "world-z10", "world-z11", "world-z12", "world-z13"];

let port, home, engine, browser, page, external, errors;
/** The bodies of POST /api/open the page sent (answered by the test). */
const opened = [];

/** Tiny made-up packs, written by the same helper the engine tests use. */
function tinyPacks(...specs) {
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"), ...specs],
    { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
}

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", async (route, request) => {
    opened.push({ body: JSON.parse(request.postData() || "{}"), page: request.headers()["x-maats-page"] ?? null });
    return route.fulfill({ status: 204 });
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const visible = async (selector) => { await slidesSettled(page); return page.isVisible(selector); };
const rowOf = (id) => `#maps-list li[data-map="${id}"]`;
const isOpen = async () => (await page.getAttribute("#settings-panel", "data-open")) === "true";
/** The pack the map draws, read from its style. */
const drawn = () => page.evaluate(() => window.__maats.map.getStyle()?.sources?.basemap?.url ?? null);

async function until(happened, complaint, ms = 15000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function openData() {
  if (!(await isOpen())) await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click("#settings-tab-data");
  await page.waitForSelector("#settings-data", { state: "visible" });
  await until(async () => (await page.$$eval("#maps-list li", (rows) => rows.length)) === ROWS.length,
    "the Map library's rows never came");
}

async function closePanel() {
  if (await isOpen()) await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
}

/** The engine's own job, asked as the page asks. */
const engineJob = () => page.evaluate(async () => (await (await fetch("/api/maps/download",
  { headers: { "X-MAATS-Page": "1" } })).json()).job);

/** The errors the page reported, without the refusals asked for on purpose. */
const unexpectedErrors = () => errors.filter((error) => !/^(409) for http:\/\/127\.0\.0\.1:\d+\/api\/maps/.test(error)
  && !/Failed to load resource: the server responded with a status of 409/.test(error));

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // A data folder of the test's own: every file COPIED (never linked), so removing one touches nothing else.
  home = mkdtempSync(join(tmpdir(), "maats-maplib-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  cpSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  // A picture map (webp tiles) deeper than the street map: before the fix it was drawn as the street map.
  tinyPacks("satellite-z14:webp:14");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => window.__maats.map.jumpTo({ center: [10, 50], zoom: 4 }));
  await mapSettled(page);
  // Set once: if the page ever reloaded, this mark would be gone.
  await page.evaluate(() => { window.__notReloaded = true; });
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: a deeper picture map is never drawn; the library lists the street maps with their words", async () => {
  // The hidden fault: the webp pack is deeper, but the map draws the vector one.
  assert.match(await drawn(), /\/packs\/world-z5\.pmtiles\?v=\d+$/);
  assert.ok(await page.isHidden("#no-map"));
  await openData();
  assert.deepEqual(await page.$$eval("#maps-list li", (rows) => rows.map((li) => li.dataset.map)), ROWS);
  // The free space is made up under --source fake (2 TB, shown the Windows way: 1.81 TB), never this PC's disk:
  // the rows do not depend on how full the disk the tests run on is.
  assert.match(await text("#maps-top"), /^Maps use \d[\d.]* MB · 1\.81 TB free on this disk$/);
  assert.match(await text("#maps-rule"), /^A download needs room for itself, and for some maps about the same again while the map is made, plus 4\.65 GB to stay free\. One map downloads at a time\./);
  assert.equal(await text("#maps-street-head"), "Street map");
  // (Terrain came in round 2: tests/window/terrain.test.mjs.)
  // Nothing is promised for later: the owner took Atlas and Explorer off the plan (9 December 2026). Satellite came
  // back in 0.3.26 as a group of its own (tests/window/satellite.test.mjs); a webp pack of another name is not one.
  assert.ok(await page.isHidden("#maps-later"));
  assert.equal(await text("#maps-later"), "");
  const others = await page.$$eval("#maps-others li", (rows) => rows.map((li) => li.textContent));
  assert.equal(others.length, 2);
  assert.match(others[0], /^satellite-z14 · zoom 0 to 14 · .* · not from the library · not a street map: never drawn yet$/);
  assert.match(others[1], /^world-z5 · zoom 0 to 5 · \d[\d.]* MB · not from the library$/);
  // A row: its name and size in Windows' units, what it shows, its licence, credit and publisher.
  const basic = rowOf("world-z8");
  assert.equal(await text(`${basic} .map-name`), "Basic");
  assert.equal(await text(`${basic} .map-size`), "534 MB");
  assert.equal(await text(`${basic} .map-sharp`), "Sharp to zoom 8 (country and region views)");
  assert.equal(await text(`${basic} .map-credit`), "Open data, credit required · © OpenStreetMap contributors, Protomaps");
  assert.equal(await text(`${basic} .map-get`), "Download · 534 MB");
  assert.equal(await text(`${rowOf("world-z11")} .map-get`), "Download · 7.56 GB");
  assert.equal(await text(`${rowOf("world-z13")} .map-get`), "Download · 33.7 GB");
  assert.ok(!(await visible(`${basic} .map-use`)));
  // The publisher's page: the engine opens the catalogue's own address; the page names only the map.
  await page.click(`${basic} .map-link`);
  await until(async () => opened.some((one) => one.body.link === "map:world-z8" && one.page === "1"),
    "the page did not ask the engine to open the publisher's page");
  // (the answer comes after the request is seen: wait for the words, do not read them at once)
  await until(async () => (await text(`${basic} .map-said`)) === "Opened in your browser.",
    "the row did not say the page was opened");
  await shot(page, FOLDER, "library", page.locator("#settings-panel"));
});

test("b: Download shows the bar, the bytes, the speed, the time left and the step; one map at a time", async () => {
  await openData();
  const standard = rowOf("world-z10");
  await page.click(`${standard} .map-get`);
  await page.waitForSelector(`${standard} .map-progress`, { state: "visible" });
  assert.ok(!(await visible(`${standard} .map-get`)), "the Download button stays while it downloads");
  // Every other row waits: one map at a time.
  await until(async () => (await text(`${rowOf("world-z12")} .map-get`)) === "Another map is downloading",
    "another row did not say a map is downloading");
  assert.ok(await page.isDisabled(`${rowOf("world-z12")} .map-get`));
  await until(async () => /^\d[\d.]* (MB|GB|KB|bytes) of 3\.53 GB · \d[\d.]* MB\/s · (about \d+ min|less than a minute) left$/
    .test(await text(`${standard} .map-words`)), async () => `the progress says "${await text(`${standard} .map-words`)}"`);
  assert.equal(await text(`${standard} .map-step`), "Downloading…");
  const bar = () => page.$eval(`${standard} .map-bar`, (one) => [one.max, one.value]);
  await until(async () => { const [max, value] = await bar(); return max > 3e9 && value > 0 && value <= max; },
    async () => `the bar is ${await bar()}`);
  await shot(page, FOLDER, "downloading", page.locator("#settings-panel"));
  await until(async () => (await text(`${standard} .map-said`)) === "Made-up download: nothing was downloaded.",
    async () => `the row says "${await text(`${standard} .map-said`)}"`);
  assert.ok(!(await visible(`${standard} .map-progress`)));
  assert.equal(await text(`${standard} .map-get`), "Download · 3.53 GB");
  assert.ok(!(await page.isDisabled(`${rowOf("world-z12")} .map-get`)));
});

test("c: Cancel asks inside the row first; Keep going carries on, Cancel download stops it", async () => {
  await openData();
  const detailed = rowOf("world-z12");
  await page.click(`${detailed} .map-get`);
  await page.waitForSelector(`${detailed} .map-progress`, { state: "visible" });
  await page.click(`${detailed} .map-cancel`);
  await page.waitForSelector(`${detailed} .map-confirm`, { state: "visible" });
  assert.match(await text(`${detailed} .map-ask`),
    /^Cancel\? (The \d[\d.]* (KB|MB|GB) already downloaded is thrown away|What has arrived so far is thrown away)\. A new download starts from zero\.$/);
  assert.equal(await text(`${detailed} .map-yes`), "Cancel download");
  assert.equal(await text(`${detailed} .map-no`), "Keep going");
  await shot(page, FOLDER, "cancel-question", page.locator(detailed));
  await page.click(`${detailed} .map-no`);
  assert.ok(!(await visible(`${detailed} .map-confirm`)));
  assert.equal((await engineJob()).state, "running");
  await page.click(`${detailed} .map-cancel`);
  await page.click(`${detailed} .map-yes`);
  await until(async () => (await text(`${detailed} .map-said`)) === "Cancelled. Nothing was kept.",
    async () => `the row says "${await text(`${detailed} .map-said`)}"`);
  assert.equal((await engineJob()).state, "cancelled");
  assert.ok(!(await visible(`${detailed} .map-progress`)));
  assert.equal(await text(`${detailed} .map-get`), "Download · 16.6 GB");
});

test("d: the download carries on while Settings is closed, and a map that arrives is used without a reload", async () => {
  await openData();
  const street = rowOf("world-z13");
  await page.click(`${street} .map-get`);
  await page.waitForSelector(`${street} .map-progress`, { state: "visible" });
  await closePanel();
  // While the made-up job runs, the made-up map is put in place (as the real job would at "Installing").
  tinyPacks("world-z13:vector:13");
  await until(async () => (await engineJob()).state === "done", "the made-up job never ended", 20000);
  // The engine's "packs" message: the map takes the new street map at once.
  await until(async () => /\/packs\/world-z13\.pmtiles\?v=\d+$/.test(await drawn() ?? ""),
    async () => `the map still draws ${await drawn()}`);
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  // Opened again: the row says how the download ended.
  await openData();
  await until(async () => (await text(`${street} .map-said`)) === "Installed. The map uses it now: no restart needed.",
    async () => `the row says "${await text(`${street} .map-said`)}"`);
  assert.equal(await text(`${street} .map-get`), "Installed · Remove");
  assert.equal(await text(`${street} .map-use`), "In use");
  await shot(page, FOLDER, "installed", page.locator("#settings-panel"));
});

test("e: Remove asks inside the row first; the map goes back to the next street map, without a reload", async () => {
  await openData();
  const street = rowOf("world-z13");
  await page.click(`${street} .map-get`);
  await page.waitForSelector(`${street} .map-confirm`, { state: "visible" });
  assert.match(await text(`${street} .map-ask`), /^Remove Street level \(\d+ bytes\)\? You can download it again later\.$/);
  assert.equal(await text(`${street} .map-yes`), "Remove");
  assert.equal(await text(`${street} .map-no`), "Keep");
  await shot(page, FOLDER, "remove-question", page.locator(street));
  await page.click(`${street} .map-no`);
  assert.ok(!(await visible(`${street} .map-confirm`)));
  assert.ok(existsSync(join(home, "packs", "world-z13.pmtiles")));
  await page.click(`${street} .map-get`);
  await page.click(`${street} .map-yes`);
  await until(async () => /^Removed\. \d+ bytes freed\.$/.test(await text(`${street} .map-said`)),
    async () => `the row says "${await text(`${street} .map-said`)}"`);
  assert.ok(!existsSync(join(home, "packs", "world-z13.pmtiles")), "the file is still there");
  assert.equal(await text(`${street} .map-get`), "Download · 33.7 GB");
  await until(async () => /\/packs\/world-z5\.pmtiles\?v=\d+$/.test(await drawn() ?? ""),
    async () => `the map still draws ${await drawn()}`);
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  assert.ok(existsSync(join(home, "packs", "world-z5.pmtiles")) && existsSync(join(home, "packs", "satellite-z14.pmtiles")));
  await closePanel();
});

test("g: the keyboard focus follows Download and Cancel; the bar and the repeated buttons are named", async () => {
  await openData();
  const standard = rowOf("world-z10");
  /** The map row and the class of the element that has the keyboard focus. */
  const focused = () => page.evaluate(() => {
    const active = document.activeElement;
    return `${active?.closest("li")?.dataset.map ?? "-"} ${active?.className ?? active?.tagName ?? "-"}`;
  });
  // Every row's link has the same words on screen; its name says which map.
  assert.equal(await page.getAttribute(`${rowOf("world-z8")} .map-link`, "aria-label"), "Protomaps' page, for Basic");
  assert.equal(await page.getAttribute(`${standard} .map-link`, "aria-label"), "Protomaps' page, for Standard");
  // Download by keyboard: the button goes, and the focus goes to that row's Cancel (not to the page).
  await page.focus(`${standard} .map-get`);
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${standard} .map-progress`, { state: "visible" });
  await until(async () => /^world-z10 .*map-cancel/.test(await focused()), async () => `the focus is on ${await focused()}`);
  assert.equal(await page.getAttribute(`${standard} .map-bar`, "aria-label"), "Download of Standard");
  assert.equal(await page.getAttribute(`${standard} .map-cancel`, "aria-label"), "Cancel the download of Standard");
  await until(async () => ((await page.getAttribute(`${standard} .map-bar`, "aria-valuetext")) ?? "") !== "",
    "the bar has no words for a screen reader");
  // Cancel by keyboard: the question is named by its own words; afterwards the focus is on the row's button.
  await page.keyboard.press("Enter");
  await page.waitForSelector(`${standard} .map-confirm`, { state: "visible" });
  const labelledBy = await page.getAttribute(`${standard} .map-confirm`, "aria-labelledby");
  assert.ok(labelledBy);
  assert.equal(await text(`#${labelledBy}`), await text(`${standard} .map-ask`));
  assert.match(await focused(), /^world-z10 .*map-no/);
  await page.keyboard.press("Shift+Tab");
  assert.match(await focused(), /^world-z10 .*map-yes/);
  await page.keyboard.press("Enter");
  await until(async () => (await text(`${standard} .map-said`)) === "Cancelled. Nothing was kept.",
    async () => `the row says "${await text(`${standard} .map-said`)}"`);
  await until(async () => /^world-z10 .*map-get/.test(await focused()), async () => `the focus is on ${await focused()}`);
  assert.equal(await text(`${standard} .map-get`), "Download · 3.53 GB");
  await closePanel();
});

test("f: nothing left this PC and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(external, []);
  assert.deepEqual(unexpectedErrors(), []);
});
