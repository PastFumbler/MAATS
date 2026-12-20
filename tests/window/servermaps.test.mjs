// Maps from your server in the window (docs/ARCHITECTURE.md, "Maps from your
// server"): the real page in headless Edge against the real engine with
// --source fake, whose made-up MAATS server (engine/mapserver.py MadeUpServer)
// lets in any key holding "accept". A scratch data folder of its own starts
// with no street map and no fonts and symbols; the test puts a COPY of the test
// pack's fonts and symbols, and of its small street map, in place while the
// made-up downloads run, as the real jobs would. Every address and key is made
// up; nothing is downloaded and no request leaves this PC. The folders are
// deleted at the end; nothing is written to tests/data.
//
// It covers: the "Server maps" row of Your keys (a pass refused, nothing of it
// shown once saved), the #server-maps block in the Map library (how the server
// stands, its maps, the switch, the cache's size and Empty, Basic and the fonts
// and symbols by the user's own press), the map drawn from the server and
// falling back to this PC's map without a reload when the server goes away,
// the Satellite look's fallback words, the strip's light, and the credits.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/servermaps.test.mjs
//
// Screenshots go to tests/artifacts/servermaps/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, launchBrowser, mapSettled, openPage, shot, sleep, slidesSettled, startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "servermaps";
const VIEWPORT = { width: 1366, height: 768 };
const ADDRESS = "maps.example.org";
/** The made-up server lets in a key that holds "accept" (engine/mapserver.py MadeUpServer). */
const KEY = `mts_${"accept-made-up-".padEnd(43, "0")}`;
const REFUSED_KEY = `mts_${"refused-made-up-".padEnd(43, "0")}`;
const PASS = `maats-pass:${ADDRESS}:${KEY}`;
const ROW = '#settings-key-list li[data-key="maats_server"]';
const NO_PASS = "No map pass on this PC. If the owner of a MAATS server gave you one, paste it under Your keys, Server "
  + "maps: sharp street and satellite maps without the big download.";
const SERVER_FALLBACK = "Satellite is not on this PC, and your server cannot give it now: showing Operations.";

let port, home, engine, browser, page, external, errors;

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
/** What is on show of an element: its visible text only. */
const shown = async (selector) => ((await page.locator(selector).innerText()) ?? "").replace(/\s+/g, " ").trim();
const isOpen = async () => (await page.getAttribute("#settings-panel", "data-open")) === "true";
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const serverPackIds = () => page.evaluate(() => window.__maats.bus.latest("state").packs
  .filter((pack) => pack.via === "server").map((pack) => pack.id));
const streetSource = () => page.evaluate(() => {
  const source = window.__maats.map.getStyle().sources.basemap;
  return source ? source.url ?? source.tiles?.[0] ?? "" : "";
});
const ask = (method, path, body) => page.evaluate(async ([method, path, body]) => {
  const reply = await fetch(path, { method, headers: { "Content-Type": "application/json", "X-MAATS-Page": "1" },
    body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, body: await reply.json().catch(() => null) };
}, [method, path, body]);
const server = async () => (await ask("GET", "/api/server")).body;

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(100);
  }
}

async function openTab(tab) {
  if (!(await isOpen())) await page.click("#settings-open");
  await page.waitForSelector("#settings-panel", { state: "visible" });
  await page.click(`#settings-tab-${tab}`);
  await page.waitForSelector(`#settings-${tab}`, { state: "visible" });
  await slidesSettled(page);
}

async function closePanel() {
  if (await isOpen()) await page.click("#settings-close");
  await page.waitForSelector("#settings-panel", { state: "hidden" });
}

/** Waits until the Server maps row has finished asking. */
async function rowAnswered() {
  await until(async () => !/^(Asking|Testing|Saving|Removing)/.test(await text(`${ROW} .key-said`)),
    "the Server maps row never got an answer");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  // No street map and no fonts and symbols: they arrive by the user's own presses below.
  home = mkdtempSync(join(tmpdir(), "maats-servermaps-"));
  mkdirSync(join(home, "packs"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate(() => { window.__notReloaded = true; });
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  // The engine's map cache (mapcache/tiles.db) may be let go a moment after the engine has gone.
  for (let tries = 0; home && existsSync(home); tries += 1) {
    try {
      rmSync(home, { recursive: true, force: true });
    } catch (error) {
      if (tries >= 80) throw error;
      await sleep(250);
    }
  }
});

test("a: without a map pass the block says where to paste one; Your keys has a Server maps row", async () => {
  await openTab("data");
  await page.waitForSelector("#server-maps", { state: "visible" });
  assert.equal(await text("#server-maps-head"), "From your MAATS server");
  assert.equal(await text("#server-maps .server-maps-state"), NO_PASS);
  // One block, at the top of the Map library, before the street maps.
  assert.deepEqual(await page.$$eval("#settings-maps > section", (all) => all.map((one) => one.id || one.dataset.group)),
    ["server-maps", "street", "satellite", "landscape", "sea", "geology"]);
  assert.ok(await page.isHidden("#server-maps .server-maps-switch-row"));
  assert.ok(await page.isHidden("#server-maps .server-maps-cache"), "no cache to speak of yet");
  await page.click("#server-maps .server-maps-keys");
  await page.waitForSelector(ROW, { state: "visible" });
  assert.deepEqual(await page.$$eval("#settings-key-list > li", (rows) => rows.map((row) => row.dataset.key)),
    ["windy_webcams", "openwaters_token", "maats_server", "windy_map_forecast"]);
  assert.equal(await text(`${ROW} h4`), "Server maps");
  assert.equal(await text(`${ROW} .key-state`), "Not set");
  assert.ok(await page.isHidden(`${ROW} .key-server`));
  assert.equal(await page.getAttribute(`${ROW} .key-input:not(.key-address)`, "type"), "password");
  assert.equal(await page.getAttribute(`${ROW} .key-save`, "class"), "settings-button key-save");
  assert.equal(await text(`${ROW} .key-save`), "Test and save");
  await shot(page, FOLDER, "a-keys-row-not-set", page.locator(ROW));
  // No server, no light in the strip.
  assert.equal(await page.locator('#sources li[data-source="maats-server"]').count(), 0);
});

test("b: a key alone without its address, and a key the server refuses, are never saved, in plain words", async () => {
  await openTab("keys");
  await page.fill(`${ROW} .key-input:not(.key-address)`, KEY);
  await page.click(`${ROW} .key-save`);
  await rowAnswered();
  assert.match(await text(`${ROW} .key-said`), /Paste the whole map pass: it starts with maats-pass:\./);
  assert.equal(await page.$eval(`${ROW} .key-said`, (line) => line.classList.contains("is-refused")), true);
  assert.equal(await page.inputValue(`${ROW} .key-input:not(.key-address)`), "", "the box keeps nothing");
  // The key alone with the server's address in the second box: the made-up server refuses it.
  await page.fill(`${ROW} .key-input:not(.key-address)`, REFUSED_KEY);
  await page.fill(`${ROW} .key-address`, `https://${ADDRESS}/`);
  await page.click(`${ROW} .key-save`);
  await rowAnswered();
  assert.match(await text(`${ROW} .key-said`), /Your server refused this key\./);
  assert.match(await text(`${ROW} .key-state`), /^Not set · refused \d\d:\d\d$/);
  assert.equal(await page.inputValue(`${ROW} .key-address`), "", "the address box keeps nothing either");
  assert.deepEqual(await serverPackIds(), []);
  assert.equal((await server()).set, false);
  // The server is asked once every 30 seconds: the row says so, and waits.
  assert.match(await text(`${ROW} .key-wait`), /^Your server is asked once every 30 seconds/);
  await shot(page, FOLDER, "b-keys-row-refused", page.locator(ROW));
  // A whole map pass pasted into the address box by mistake moves to the hidden box at once.
  await page.fill(`${ROW} .key-address`, PASS);
  assert.equal(await page.inputValue(`${ROW} .key-address`), "", "the pass never stays in the plain box");
  assert.equal(await page.inputValue(`${ROW} .key-input:not(.key-address)`), PASS);
  assert.equal(await page.getAttribute(`${ROW} .key-input:not(.key-address)`, "type"), "password");
  await page.fill(`${ROW} .key-input:not(.key-address)`, "");
});

test("c: the whole map pass is saved once the server accepts it; neither its address nor its key is shown", async () => {
  await openTab("keys");
  await until(async () => (await text(`${ROW} .key-wait`)) === "", "the 30-second wait never ended", 40000);
  await page.fill(`${ROW} .key-input:not(.key-address)`, PASS);
  await page.click(`${ROW} .key-save`);
  await rowAnswered();
  assert.match(await text(`${ROW} .key-said`), /^Your server accepted this key\. Maps it offers: Street map \(sharp to zoom 13\), Satellite \(sharp to zoom 10\)\. Saved\.$/);
  assert.match(await text(`${ROW} .key-state`), /^Set · accepted \d\d:\d\d$/, "no last characters of the key");
  await until(async () => (await text(`${ROW} .key-server`)) === "Your server: maps online",
    async () => `the row says "${await text(`${ROW} .key-server`)}"`);
  const panel = await page.textContent("#settings-panel");
  for (const secret of [ADDRESS, KEY, KEY.slice(-4), "maats-pass"]) {
    assert.ok(!panel.includes(secret) || secret === "maats-pass" && panel.includes("(maats-pass:...)"), secret);
  }
  assert.equal(await page.inputValue(`${ROW} .key-input:not(.key-address)`), "");
  await shot(page, FOLDER, "c-keys-row-set", page.locator(ROW));
  // The strip's light: Your server, online.
  const light = '#sources li[data-source="maats-server"]';
  await until(async () => (await page.locator(light).count()) === 1, "no light for the server");
  assert.equal(await text(`${light} .source-state`), "online");
  assert.equal(await page.getAttribute(light, "data-state"), "live");
  // No street map anywhere yet: the fonts and symbols are missing, so the server's street map is not drawn.
  assert.deepEqual(await serverPackIds(), ["server-satellite"]);
  assert.equal(await streetSource(), "");
});

test("d: the fonts and symbols and Basic come by the user's own presses; then the server's street map is drawn", async () => {
  await openTab("data");
  await until(async () => (await text("#server-maps .server-maps-state")) === "Your server: maps online",
    async () => `the block says "${await text("#server-maps .server-maps-state")}"`);
  assert.ok(await page.isVisible("#server-maps .server-maps-assets"));
  assert.ok(await page.isVisible("#server-maps .server-maps-basic"));
  assert.match(await shown("#server-maps .server-maps-list"), /Street map: sharp to zoom 13 · Not used yet: it needs the fonts and symbols/);
  await shot(page, FOLDER, "d-block-needs-fonts", page.locator("#server-maps"));
  await page.click("#server-maps .server-maps-assets-get");
  // While the made-up job runs, the fonts and symbols are put in place (as the real job would).
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  await until(async () => (await serverPackIds()).includes("server-street"), "the server's street map never came", 40000);
  await until(async () => (await streetSource()).includes("/maptiles/street/{z}/{x}/{y}.mvt?b="),
    async () => `the map reads ${await streetSource()}`);
  await until(() => page.isHidden("#server-maps .server-maps-assets"), "the fonts tip stayed");
  // The made-up job ends on its own; one map download at a time.
  await until(async () => (await ask("GET", "/api/maps")).body.job?.state !== "running", "the fonts job never ended", 40000);
  await until(async () => (await shown("#server-maps .server-maps-list")).startsWith("Street map: sharp to zoom 13 · In use"),
    async () => `the block says "${await shown("#server-maps .server-maps-list")}"`);
  // Basic: downloaded only when pressed; put in place while the made-up job runs.
  await page.click("#server-maps .server-maps-basic-get");
  await until(async () => (await text("#server-maps .server-maps-said")) === "Basic is asked for: see its row under Street map.",
    async () => `the block says "${await text("#server-maps .server-maps-said")}"`);
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z8.pmtiles"));
  const basic = '#maps-list li[data-map="world-z8"]';
  await until(async () => (await page.getAttribute(basic, "data-state")) === "installed", "Basic never arrived", 40000);
  await until(() => page.isHidden("#server-maps .server-maps-basic"), "the Basic tip stayed");
  // The server's street map is sharper: it is drawn, Basic waits for the server to go away.
  await until(async () => (await text(`${basic} .map-use`)) === "Used while your server cannot be reached",
    async () => `Basic says "${await text(`${basic} .map-use`)}"`);
  assert.ok((await streetSource()).includes("/maptiles/street/"));
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  await shot(page, FOLDER, "d-block-online", page.locator("#server-maps"));
});

test("e: the Satellite look from the server, and the credits in the server's own words", async () => {
  await closePanel();
  await page.waitForSelector('#toolbar-right button[data-style="satellite"]', { state: "visible" });
  await page.click('#toolbar-right button[data-style="satellite"]');
  await until(async () => (await look())?.style === "satellite", "Satellite was not drawn");
  const sources = await page.evaluate(() => window.__maats.map.getStyle().sources);
  assert.match(sources.satellite.tiles[0], /\/maptiles\/satellite\/\{z\}\/\{x\}\/\{y\}\.webp\?b=/);
  await mapSettled(page);
  await shot(page, FOLDER, "e-satellite-from-server");
  await page.click("#credits-button");
  await page.waitForSelector("#credits-panel", { state: "visible" });
  const mapLines = await page.$$eval('#credits-list section[data-group="map"] .credit-line', (lines) =>
    lines.map((line) => line.textContent.replace(/\s+/g, " ").trim()));
  // The server's own words (its index.json's, as GET /api/server passes them on), then who delivered them.
  const maps = (await server()).maps;
  for (const one of maps) {
    const name = one.id === "street" ? "Street map" : "Satellite";
    assert.ok(mapLines.some((line) => line.startsWith(`${name}: ${one.credit}`) && line.includes(one.licence)),
      `${one.id}: ${mapLines.join(" | ")}`);
  }
  assert.ok(mapLines.some((line) => line === "Delivered by your MAATS server"), mapLines.join(" | "));
  assert.ok(!mapLines.join(" ").includes(ADDRESS));
  await shot(page, FOLDER, "e-credits", page.locator("#credits-panel"));
  await page.click("#credits-close");
});

test("f: the server goes away: this PC's map at once, one quiet line, the Satellite look's words; then back", async () => {
  await ask("POST", "/api/test/server", { reachable: false });
  await until(async () => (await serverPackIds()).length === 0, "the server's maps stayed");
  await until(async () => (await streetSource()).startsWith("pmtiles://"), async () => `the map reads ${await streetSource()}`);
  assert.match(await streetSource(), /\/packs\/world-z8\.pmtiles/);
  await until(async () => (await look())?.style === "ops", "Satellite did not fall back");
  await until(async () => (await text("#style-said")) === SERVER_FALLBACK, async () => `the toolbar says "${await text("#style-said")}"`);
  const light = '#sources li[data-source="maats-server"]';
  await until(async () => (await text(`${light} .source-state`)) === "not reachable",
    async () => `the light says "${await text(`${light} .source-state`)}"`);
  const note = '#source-notes p[data-source="maats-server"]';
  await until(() => page.isVisible(note), "no line over the map");
  assert.equal(await text(note), "Your server is not reachable: the maps on this PC are used.");
  assert.equal(await page.evaluate(() => window.__notReloaded), true, "the page was reloaded");
  await mapSettled(page);
  await shot(page, FOLDER, "f-server-away");
  await ask("POST", "/api/test/server", { reachable: true });
  await until(async () => (await serverPackIds()).length === 2, "the server's maps never came back", 30000);
  await until(async () => (await streetSource()).includes("/maptiles/street/"), "the server's street map was not drawn again");
  await until(() => page.isHidden(note), "the line over the map stayed");
  // The day's allowance used up: the light says so, and the line over the map gives the engine's own words.
  await ask("POST", "/api/test/server", { limit: "daily" });
  await until(async () => (await text(`${light} .source-state`)) === "limit reached",
    async () => `the light says "${await text(`${light} .source-state`)}"`);
  await until(() => page.isVisible(note), "no line over the map for the used-up allowance");
  assert.match(await text(note), /daily map allowance is used up/);
  await until(async () => (await serverPackIds()).length === 0, "the server's maps stayed while limited");
  await ask("POST", "/api/test/server", { limit: null });
  await until(async () => (await text(`${light} .source-state`)) === "online",
    async () => `the light still says "${await text(`${light} .source-state`)}"`, 30000);
  await until(async () => (await serverPackIds()).length === 2, "the server's maps never came back after the limit", 30000);
  await until(() => page.isHidden(note), "the line over the map stayed after the limit");
});

test("g: the switch, the cache's size and Empty", async () => {
  await openTab("data");
  const onSwitch = "#server-maps .server-maps-switch";
  await until(async () => (await page.getAttribute(onSwitch, "aria-checked")) === "true", "the switch is not on");
  await page.click(onSwitch);
  await until(async () => (await page.getAttribute(onSwitch, "aria-checked")) === "false", "the switch did not turn off");
  await until(async () => (await serverPackIds()).length === 0, "the server's maps stayed while switched off");
  await until(async () => (await streetSource()).startsWith("pmtiles://"), "this PC's map was not drawn");
  assert.equal((await ask("GET", "/api/state")).body.settings.map_server_on, false);
  await until(async () => (await shown("#server-maps .server-maps-list")).includes("Not used: switched off below"),
    async () => `the block says "${await shown("#server-maps .server-maps-list")}"`);
  await shot(page, FOLDER, "g-switched-off", page.locator("#server-maps"));
  await page.click(onSwitch);
  await until(async () => (await serverPackIds()).length === 2, "the server's maps did not come back", 30000);
  // The cache: 2 GB, then 1 GB; then emptied.
  const choice = (gb) => `#server-maps .server-maps-choice[data-bytes="${gb * 1024 ** 3}"]`;
  assert.equal(await page.getAttribute(choice(2), "aria-checked"), "true");
  await page.click(choice(1));
  await until(async () => (await page.getAttribute(choice(1), "aria-checked")) === "true", "1 GB was not chosen");
  assert.equal((await ask("GET", "/api/state")).body.settings.map_cache_mb, 1024);
  assert.match(await text("#server-maps .server-maps-cache-line"), /^Map cache: .+ of 1 GB · [\d,]+ pictures?$/);
  await page.click("#server-maps .server-maps-empty");
  await until(async () => (await text("#server-maps .server-maps-said")) === "The map cache is empty.",
    async () => `the block says "${await text("#server-maps .server-maps-said")}"`);
  assert.match(await text("#server-maps .server-maps-cache-line"), /^Map cache: 0 bytes of 1 GB · 0 pictures$/);
  await shot(page, FOLDER, "g-block", page.locator("#server-maps"));
});

test("h: removing the map pass: this PC's maps again, the light goes; nothing of the server was ever asked from outside", async () => {
  await openTab("keys");
  await page.click(`${ROW} .key-remove`);
  await page.click(`${ROW} .key-remove-yes`);
  await rowAnswered();
  assert.match(await text(`${ROW} .key-said`), /The maps on this PC are used; the map cache stays until you empty it\.$/);
  assert.equal(await text(`${ROW} .key-state`), "Not set");
  await until(async () => (await serverPackIds()).length === 0, "the server's maps stayed");
  await until(async () => (await page.locator('#sources li[data-source="maats-server"]').count()) === 0, "the light stayed");
  await openTab("data");
  await until(async () => (await text("#server-maps .server-maps-state")) === NO_PASS, "the block did not follow");
  await closePanel();
  assert.deepEqual(external, [], "a request left the machine");
  // Expected, and nothing else: the key alone refused (400, test b), and tiles the map asked for in the moment
  // the server went away (503).
  const expected = [/^400 for http:\/\/127\.0\.0\.1:\d+\/api\/keys\/maats_server$/, /status of 400 \(Bad Request\)$/,
    /^503 for http:\/\/127\.0\.0\.1:\d+\/maptiles\//, /status of 503/];
  assert.deepEqual(errors.filter((error) => !expected.some((one) => one.test(error))), []);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
});
