// The From satellites layers in the window (docs/ARCHITECTURE.md, "From
// satellites"): the real page in headless Edge against the real engine with
// --source fake, in a scratch data folder of its own (a COPY of the test
// pack's fonts, symbols and small street map, and the made-up satellite and
// terrain packs of tests/helpers/tinypacks.py, so that every look can be
// drawn). The engine makes up the cloud pictures, the aurora, the radio fade,
// the fire hot spots and the volcanic ash warnings; nothing is fetched from
// NASA, NOAA or anywhere else, and nothing is written to tests/data. The
// folder is deleted at the end.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && node --test --test-concurrency=1 --test-timeout=600000 ../tests/window/fromspace.test.mjs
//
// Screenshots go to tests/artifacts/fromspace/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  frameTimes, freePort, goTo, launchBrowser, LOOK_KEYS, mapSettled, openPage, reveal, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, tinyPacks,
} from "./harness.mjs";

const FOLDER = "fromspace";
const VIEWPORT = { width: 1366, height: 768 };
const SMALL = { width: 1000, height: 560 };

let port, home, engine, browser, page, external, errors, items;
/** Every request the page made to the From satellites routes: [time, url, status]. */
const heard = [];

async function prepare(p) {
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  p.on("response", (response) => {
    const url = new URL(response.url());
    if (/^\/(space\/|api\/space)/.test(url.pathname)) heard.push([Date.now(), url.pathname, response.status(),
      response.headers()["content-type"] ?? ""]);
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const probe = () => page.evaluate(() => window.__maats.space());
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const SWITCH = (layer) => `#space button[data-space="${layer}"]`;
const LINES = (layer) => `#space .space-row[data-layer="${layer}"] .space-lines`;
const pointerAway = () => page.mouse.move(30, 690);
const save = (name, target = page) => shot(target, FOLDER, name);

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** The engine's own routes, asked from here (not from the page: its request log stays the page's own). */
async function engineAsk(method, path, body) {
  const origin = `http://127.0.0.1:${port}`;
  const reply = await fetch(`${origin}${path}`, {
    method, headers: { Cookie: "maats=test", "Content-Type": "application/json", Origin: origin },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: reply.status, type: reply.headers.get("content-type"), cache: reply.headers.get("cache-control"),
    body: reply.headers.get("content-type")?.includes("json") ? await reply.json() : Buffer.from(await reply.arrayBuffer()) };
}

async function openCard() {
  if ((await attr("#space", "data-open")) !== "true") await page.click("#space-button");
  await page.waitForSelector("#space-body", { state: "visible" });
}

async function fold() {
  if ((await attr("#space", "data-open")) === "true") await page.click("#space-fold");
  await page.waitForSelector("#space-body", { state: "hidden" });
}

/** A From satellites switch on or off, by a click in the card; waits for the engine to say so. */
async function press(layer, on) {
  await openCard();
  const checked = async () => (await attr(SWITCH(layer), "aria-checked")) === "true";
  if ((await checked()) !== on) await page.click(SWITCH(layer));
  if (layer === "radio") {
    await until(async () => (await engineState()).settings.aurora_radio === on, `the radio option did not go ${on}`);
  } else {
    await until(async () => (await engineState()).layers[layer] === on, `${layer} did not go ${on ? "on" : "off"}`);
  }
  await until(async () => (await checked()) === on, `the ${layer} switch does not say ${on}`);
}

async function allOff() {
  for (const layer of ["clouds", "fires", "ash", "aurora"]) await press(layer, false);
}

async function chooseLook(id) {
  await pointerAway();
  await page.keyboard.press(LOOK_KEYS[id]);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === id,
    `the look did not become ${id}`);
  await mapSettled(page);
}

/** Where the clouds lie in the style now: their index, the night side's last, the countries', airports' and names'
 *  first, the ash fill's index. */
const order = () => page.evaluate(() => {
  const { map } = window.__maats;
  const all = map.getLayersOrder();
  const at = (test) => all.map((id, index) => (test(id) ? index : -1)).filter((index) => index >= 0);
  const symbols = at((id) => map.getLayer(id).type === "symbol");
  return {
    clouds: all.indexOf("space-clouds"), aurora: all.indexOf("space-aurora"), wxmap: all.indexOf("wxmap"),
    night: Math.max(-1, ...at((id) => /^daynight-/.test(id))),
    countries: Math.min(Infinity, ...at((id) => /^countries-/.test(id))),
    names: Math.min(Infinity, ...symbols),
    ash: all.indexOf("ash-areas-fill"), infra: Math.min(Infinity, ...at((id) => /^infra-/.test(id))),
  };
});

const rectOf = (selector) => page.evaluate((selector) => {
  const found = document.querySelector(selector);
  if (!found || found.hidden || found.getClientRects().length === 0) return null;
  const { left, top, right, bottom } = found.getBoundingClientRect();
  return { left, top, right, bottom };
}, selector);

const inside = (inner, outer) => inner.left >= outer.left - 0.5 && inner.top >= outer.top - 0.5
  && inner.right <= outer.right + 0.5 && inner.bottom <= outer.bottom + 0.5;
const overlaps = (one, two) => one.left < two.right && two.left < one.right && one.top < two.bottom && two.top < one.bottom;

function noExternal() {
  assert.deepEqual(external, [], `requests left this PC: ${external.join(", ")}`);
}

/** The page's errors. */
const realErrors = () => [...errors];

/** A place on the map (lon, lat) in page pixels, on the world copy nearest the middle of the view. */
const onScreen = (lon, lat) => page.evaluate(([lon, lat]) => {
  const { map } = window.__maats;
  const corner = map.getContainer().getBoundingClientRect();
  const middle = map.getCenter().lng;
  const at = map.project([lon + 360 * Math.round((middle - lon) / 360), lat]);
  return { x: corner.left + at.x, y: corner.top + at.y, inside: at.x > 40 && at.y > 60 && at.x < corner.width - 40
    && at.y < corner.height - 60 };
}, [lon, lat]);

/** The deck.gl layers drawn now (id and the props the tests look at). */
const deckLayers = () => page.evaluate(() => window.__maats.fleet.overlay._deck.props.layers
  .map((one) => ({ id: one.id, billboard: one.props.billboard ?? null, pickable: one.props.pickable ?? null })));

/** A pairs list (dl) as label -> value. */
const pairs = (selector) => page.evaluate((selector) => Object.fromEntries([...document.querySelectorAll(`${selector} dt`)]
  .map((dt) => [dt.textContent.trim(), dt.nextElementSibling?.textContent.trim() ?? ""])), selector);

const latest = (event) => page.evaluate((event) => window.__maats.bus.latest(event) ?? null, event);

/** Moves the pointer onto a point (from a little away, so the map hears a move). */
async function pointAt(at) {
  await page.mouse.move(at.x - 6, at.y - 6);
  await page.mouse.move(at.x, at.y);
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-fromspace-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  tinyPacks(join(home, "packs"), "satellite-z10:satellite:10", "terrain-z7:terrain:7", "seabed-z7:seabed:4");
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, -60, 20, 2.2);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: off at start: the button shows in the bottom strip, the card is folded, nothing of the layers is drawn or asked for", async () => {
  await mapSettled(page);
  assert.ok(await page.isVisible("#space-button"));
  assert.equal(await page.evaluate(() => document.getElementById("space-button").parentElement.id), "strip-bottom");
  assert.equal(await page.innerText("#space-button"), "From satellites");
  // At 1250 px and less it reads just "Satellites"; its name for screen readers stays whole.
  await page.setViewportSize(SMALL);
  await until(async () => (await page.innerText("#space-button")).trim() === "Satellites",
    async () => `at 1000 the button reads "${await page.innerText("#space-button")}"`);
  await page.setViewportSize(VIEWPORT);
  await until(async () => (await page.innerText("#space-button")).trim() === "From satellites", "the button did not get its long words back");
  assert.equal(await attr("#space-button", "aria-expanded"), "false");
  assert.equal(await attr("#space-button", "aria-keyshortcuts"), "K");
  await until(async () => (await attr("#space-button", "aria-label")) === "From satellites, all off",
    async () => `the button is named ${await attr("#space-button", "aria-label")}`);
  assert.ok(await page.isHidden("#space-body"));
  // Folded, nothing of the card lies over the map.
  assert.equal(await rectOf("#space"), null);
  const seen = await probe();
  assert.deepEqual(seen.order, []);
  assert.equal(seen.all.filter((id) => /^(space-|ash-)/.test(id)).length, 0);
  assert.equal(seen.clouds.layer, false);
  assert.deepEqual(seen.timers, { ageTimer: null, safetyNet: null });
  const deck = await page.evaluate(() => window.__maats.fleet.overlay._deck.props.layers.map((one) => one.id));
  assert.equal(deck.filter((id) => /^(space|fire|ash)/.test(id)).length, 0);
  assert.deepEqual(heard, []);
  const state = await engineState();
  assert.equal(state.sources.filter((source) => source.kind === "fromspace").length, 0);
  assert.equal(await page.locator('#sources li[data-source^="fake-gibs"]').count(), 0);
  for (const layer of ["clouds", "fires", "ash", "aurora"]) assert.equal(state.layers[layer], false);
  // Open: four switches, all off, in the plan's words.
  await openCard();
  assert.deepEqual(await page.locator("#space-rows > .space-row > .space-switch .space-name").allTextContents(),
    ["Live clouds", "Fire hot spots", "Volcanic ash", "Aurora"]);
  assert.deepEqual(await page.locator("#space-rows > .space-row > .space-switch").evaluateAll(
    (buttons) => buttons.map((button) => [button.getAttribute("role"), button.getAttribute("aria-checked")])),
  [["switch", "false"], ["switch", "false"], ["switch", "false"], ["switch", "false"]]);
  assert.equal(await text("#space-credit"), "");
  await save("a-open-all-off", page.locator("#space"));
  await fold();
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("m: K opens the card on its first switch, Space switches, Esc folds; with all off no timer runs and nothing is asked", async () => {
  await pointerAway();
  await page.locator("#map canvas").first().focus();
  await page.keyboard.press("k");
  await page.waitForSelector("#space-body", { state: "visible" });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.space), "clouds");
  await page.keyboard.press(" ");
  await until(async () => (await engineState()).layers.clouds === true, "Space did not switch the clouds on");
  await until(async () => (await probe()).timers.ageTimer !== null && (await probe()).timers.safetyNet !== null,
    "no timer runs while the clouds are on");
  await page.keyboard.press(" ");
  await until(async () => (await engineState()).layers.clouds === false, "Space did not switch the clouds off");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#space-body", { state: "hidden" });
  assert.equal(await page.evaluate(() => document.activeElement?.id), "space-button");
  await until(async () => {
    const { timers } = await probe();
    return timers.ageTimer === null && timers.safetyNet === null;
  }, async () => `timers still run: ${JSON.stringify((await probe()).timers)}`);
  // Over five seconds of real time, all off: the page asks nothing and the engine fetches nothing.
  const before = (await engineAsk("POST", "/api/test/space", {})).body.fetches;
  const from = Date.now();
  await sleep(5200);
  assert.deepEqual(heard.filter(([when]) => when >= from), []);
  assert.deepEqual((await engineAsk("POST", "/api/test/space", {})).body.fetches, before);
  assert.deepEqual(realErrors(), []);
});

test("b: Live clouds: the pictures under the names, their times and the hourly strip on the card, the credit, the strip says Clouds", async () => {
  await goTo(page, -60, 20, 2.2);
  await press("clouds", true);
  await until(async () => (await probe()).clouds.tiles !== null, "no cloud tiles in the style");
  const seen = await probe();
  const origin = `http://127.0.0.1:${port}`;
  assert.match(seen.clouds.tiles, new RegExp(`^${origin}/space/clouds/\\d{12}-\\d{12}-\\d{12}-\\d{12}/\\{z\\}/\\{x\\}/\\{y\\}\\.png$`));
  assert.equal(seen.clouds.layer, true);
  assert.equal(seen.clouds.maxzoom, 5);
  assert.deepEqual(seen.order, ["space-clouds"]);
  await until(async () => /^Clouds: Pacific \d\d:\d\d, Americas \d\d:\d\d, Asia \d\d:\d\d UTC, about \d+ min old\./.test(await text(LINES("clouds"))),
    async () => `the card says ${await text(LINES("clouds"))}`);
  await until(async () => /Europe, Africa and the Indian Ocean: \d\d:00 UTC, hourly, about \d+ min old\.$/.test(await text(LINES("clouds"))),
    async () => `the card says ${await text(LINES("clouds"))}`);
  assert.match(await text('#space .space-row[data-layer="clouds"] .space-note'), /the higher and colder the cloud, the whiter/);
  // A screen reader hears which layers are on, and each switch with its time line.
  assert.equal(await attr("#space-button", "aria-label"), "From satellites, on: Live clouds");
  assert.equal(await attr(SWITCH("clouds"), "aria-describedby"), "space-lines-clouds");
  assert.equal(await attr(SWITCH("fires"), "aria-describedby"), null);
  assert.equal(await text("#space-credit"), "Clouds: NASA GIBS, with pictures from NOAA (GOES) and JMA (Himawari); over Europe, "
    + "Africa and the Indian Ocean, NOAA/NESDIS GMGSI, which includes EUMETSAT Meteosat data, recoloured here and not endorsed by NOAA.");
  await mapSettled(page);
  await until(() => heard.some(([, path, status, type]) => /^\/space\/clouds\//.test(path) && status === 200 && type === "image/png"),
    "no cloud tile was asked for and drawn");
  // The button's dot.
  await fold();
  assert.equal(await page.locator('#space-dots .space-dot[data-layer="clouds"]').count(), 1);
  // The bottom strip's light reads "Clouds", not "Satellites 1".
  const light = '#sources li[data-source="fake-gibs"]';
  await until(async () => (await page.locator(light).count()) === 1, "no light for the clouds");
  await until(async () => (await text(`${light} .source-short`)) === "Clouds",
    async () => `the light says ${await text(`${light} .source-short`)}`);
  assert.doesNotMatch(await text(light), /Satellites/);
  await save("b-clouds");
  // Zoomed in to 8: nothing is asked above zoom 5 (the map stretches the zoom 5 pictures).
  const from = Date.now();
  await goTo(page, -75, 25, 8);
  await mapSettled(page);
  const zooms = heard.filter(([when, path]) => when >= from && /^\/space\/clouds\//.test(path))
    .map(([, path]) => Number(path.split("/")[4]));
  assert.ok(zooms.every((z) => z <= 5), `tiles asked above zoom 5: ${zooms.join(", ")}`);
  // Over Africa: the hourly strip is drawn (not the shared see-through tile a place beyond 79 N gets).
  const stamp = seen.clouds.tiles.split("/")[5];
  const africa = await engineAsk("GET", `/space/clouds/${stamp}/3/4/3.png`);
  assert.equal(africa.status, 200);
  assert.equal(africa.type, "image/png");
  const pole = await engineAsk("GET", `/space/clouds/${stamp}/3/2/0.png`);
  assert.equal(pole.status, 200);
  assert.ok(!africa.body.equals(pole.body), "Africa got the see-through tile");
  // The joins at 5 W and 70.5 E have no see-through gap: across the middle row of the tiles beside them (48 N and, where
  // the made-up disks of GOES-East and Himawari end short of the joins, 70.6 N) every pixel is drawn.
  const joins = await page.evaluate(async (template) => {
    const rows = {};
    for (const [x, y] of [[7, 5], [11, 5], [7, 3], [11, 3]]) {
      const answer = await fetch(template.replace("{z}", "4").replace("{x}", String(x)).replace("{y}", String(y)));
      const picture = await createImageBitmap(await answer.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      const canvas = new OffscreenCanvas(256, 256);
      const context = canvas.getContext("2d");
      context.drawImage(picture, 0, 0);
      const data = context.getImageData(0, 128, 256, 1).data;
      rows[`4/${x}/${y}`] = Array.from({ length: 256 }, (_, px) => data[px * 4 + 3]);
    }
    return rows;
  }, seen.clouds.tiles);
  for (const [tile, row] of Object.entries(joins)) {
    assert.ok(Math.min(...row) > 40, `a see-through gap in ${tile}: ${row.join(" ")}`);
  }
  await goTo(page, 20, 5, 3);
  await mapSettled(page);
  await goTo(page, -60, 20, 2.2);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("c: in every look and with the night side on, the clouds lie above the night and the weather and under the countries and names", async () => {
  await press("clouds", true);
  await page.click("#daynight-toggle");
  await until(async () => (await order()).night >= 0, "the night side is not drawn");
  // The weather colours too, and the countries' outlines.
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { countries: true }));
  await until(async () => (await order()).countries < Infinity, "the countries are not drawn");
  const paint = { ops: [0.85, 1], satellite: [0.75, 1], terrain: [0.8, 0.85], seabed: [0.8, 1] };
  for (const look of ["ops", "satellite", "terrain", "seabed"]) {
    await chooseLook(look);
    await until(async () => (await order()).clouds >= 0, `no clouds in the ${look} look`);
    const where = await order();
    assert.ok(where.night < where.clouds, `${look}: the night is over the clouds ${JSON.stringify(where)}`);
    assert.ok(where.clouds < where.names, `${look}: the clouds are over the names ${JSON.stringify(where)}`);
    assert.ok(where.clouds < where.countries, `${look}: the clouds are over the countries ${JSON.stringify(where)}`);
    await until(async () => {
      const opacity = await page.evaluate(() => window.__maats.map.getPaintProperty("space-clouds", "raster-opacity"));
      const brightness = await page.evaluate(() => window.__maats.map.getPaintProperty("space-clouds", "raster-brightness-max") ?? 1);
      return opacity === paint[look][0] && brightness === paint[look][1];
    }, `${look}: the clouds are not painted ${paint[look]}`);
    await save(`c-${look}`);
  }
  await chooseLook("ops");
  await page.click("#daynight-toggle");
  await until(async () => (await order()).night < 0, "the night side is still drawn");
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { countries: false }));
  await until(async () => (await order()).countries === Infinity, "the countries are still drawn");
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("f: Aurora: its pictures, its line and legend; its option draws where long-range radio fades", async () => {
  await press("aurora", true);
  await until(async () => (await probe()).aurora.layer, "no aurora layer");
  const seen = await probe();
  assert.match(seen.aurora.tiles, /\/space\/aurora\/\d{12}-[0-9a-f]{8}\/\{z\}\/\{x\}\/\{y\}\.png$/);
  assert.equal(seen.aurora.maxzoom, 4);
  assert.deepEqual(seen.order, ["space-clouds", "space-aurora"]);
  await until(async () => /^Aurora forecast for \d\d:\d\d UTC\. Geomagnetic storm: G1 minor\. Kp 4\.3 \(magnetic activity, 0 to 9\)\.$/.test(await text(LINES("aurora"))),
    async () => `the card says ${await text(LINES("aurora"))}`);
  assert.equal(await text('#space .space-row[data-layer="aurora"] .space-legend-title'), "Chance of aurora overhead");
  assert.deepEqual(await page.locator('#space .space-row[data-layer="aurora"] .space-legend').first().locator(".space-ticks span").allTextContents(),
    ["10%", "30%", "50%", "70%", "90%"]);
  assert.equal(await text("#space-credit"),
    "Clouds: NASA GIBS, with pictures from NOAA (GOES) and JMA (Himawari); over Europe, Africa and the Indian Ocean, "
    + "NOAA/NESDIS GMGSI, which includes EUMETSAT Meteosat data, recoloured here and not endorsed by NOAA. "
    + "Aurora and space weather: NOAA SWPC.");
  // The option: off at start.
  assert.equal(await text(`${SWITCH("radio")} .space-name`), "Where long-range radio fades");
  assert.equal(await attr(SWITCH("radio"), "aria-checked"), "false");
  assert.equal((await probe()).radio.layer, false);
  await press("radio", true);
  await until(async () => (await probe()).radio.layer, "no radio fade layer");
  assert.deepEqual((await probe()).order, ["space-clouds", "space-aurora", "space-radio"]);
  await until(async () => /^Long-range \(shortwave\) radio may fade in the shaded areas \(up to \d+ MHz\), \d\d:\d\d UTC\.$/
    .test(await text("#space .space-radio .space-lines")), async () => `the card says ${await text("#space .space-radio .space-lines")}`);
  await goTo(page, 0, 0, 1.5);
  await mapSettled(page);
  await save("f-aurora-radio");
  await press("radio", false);
  await until(async () => !(await probe()).radio.layer, "the radio fade is still drawn");
  assert.ok(await page.isHidden("#space .space-radio"));
  await goTo(page, -60, 20, 2.2);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("g: the switches are remembered over a reload and a new start of the engine; fires and ash stay off", async () => {
  await press("clouds", true);
  await press("aurora", true);
  await until(async () => {
    const { settings } = await engineState();
    return settings.clouds_on === true && settings.aurora_on === true && !settings.fires_on && !settings.ash_on;
  }, "the switches were not saved");
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await probe()).clouds.layer && (await probe()).aurora.layer, "not drawn after a reload");
  await stopEngine(engine);
  engine = await startTestEngine(port, home);
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => {
    const { layers } = await engineState();
    return layers.clouds === true && layers.aurora === true;
  }, async () => `after a new start the engine has ${JSON.stringify((await engineState()).layers)}`);
  const { layers } = await engineState();
  assert.equal(layers.fires, false);
  assert.equal(layers.ash, false);
  await until(async () => (await probe()).clouds.layer && (await probe()).aurora.layer, "not drawn after a new start");
  await openCard();
  assert.equal(await attr(SWITCH("clouds"), "aria-checked"), "true");
  assert.equal(await attr(SWITCH("aurora"), "aria-checked"), "true");
  assert.equal(await attr(SWITCH("fires"), "aria-checked"), "false");
  await goTo(page, -60, 20, 2.2);
  errors.splice(0);                        // the lost engine's own errors, on purpose
  noExternal();
});

test("d: Fire hot spots: thinned when zoomed out, the hover card and the details, the legend, the note and the credit", async () => {
  await press("clouds", false);
  await press("aurora", false);
  await goTo(page, 25, -6, 2.6);
  await press("fires", true);
  await until(async () => (await probe()).fires.count === 300, async () => `fires: ${JSON.stringify((await probe()).fires)}`);
  const seen = await probe();
  assert.equal(seen.fires.zoomStep, 0);
  assert.ok(seen.fires.drawn > 0 && seen.fires.drawn < 300, `not thinned: ${seen.fires.drawn}`);
  await until(async () => (await deckLayers()).some((one) => one.id === "space-fires"), "no hot spot layer drawn");
  assert.deepEqual((await deckLayers()).find((one) => one.id === "space-fires"), { id: "space-fires", billboard: true, pickable: true });
  // The card: the count and the newest, the legend, the notes, the credit.
  await until(async () => /^300 hot spots in the last 24 hours, newest \d\d:\d\d UTC \(.+ ago\)\.$/.test(await text(LINES("fires"))),
    async () => `the card says ${await text(LINES("fires"))}`);
  const row = '#space .space-row[data-layer="fires"]';
  assert.equal(await text(`${row} .space-legend-title`), "Fire power");
  assert.deepEqual(await page.locator(`${row} .space-steps li`).allTextContents(),
    ["under 10 MW", "10 to 50 MW", "50 to 200 MW", "200 MW or more"]);
  assert.deepEqual(await page.locator(`${row} .space-note`).allTextContents(), [
    "Hot spots seen from space in the last 24 hours; can include gas flares, volcanoes and factories.",
    "Detections the satellites marked as low confidence are left out."]);
  assert.equal(await text("#space-credit"), "Fire hot spots: NASA FIRMS.");
  await save("d-fires-card", page.locator("#space"));
  await fold();
  // The mark that stands for the most hot spots near it (the made-up clump of 30).
  const spots = await page.evaluate(() => window.__maats.spaceFires(400));
  const spot = spots.filter((one) => one.hidden > 0).sort((x, y) => y.hidden - x.hidden)[0];
  assert.ok(spot, "no mark stands for several hot spots");
  const at = await onScreen(spot.lon, spot.lat);
  assert.ok(at.inside, `the clump is not in view: ${JSON.stringify(at)}`);
  await pointAt(at);
  await until(async () => (await latest("space:hover"))?.fire !== undefined, "the pointer on a hot spot gave no hover");
  await page.waitForSelector("#hover-card", { state: "visible" });
  assert.equal(await text("#hover-card .card-name"), "Fire hot spot");
  const hoverRows = await page.locator("#hover-card dt").allTextContents();
  assert.deepEqual(hoverRows, ["Seen", "Satellite", "Confidence", "Fire power", "Day or night"]);
  assert.match(await text("#hover-card .card-foot"), /^And \d+ more hot spots? near here; zoom in to see each\. Click for details$/);
  await save("d-fires-hover");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await attr("#details", "data-form")) === "space" && await page.isVisible("#spacepanel-form"),
    "the click did not open the hot spot's card");
  assert.equal(await text("#spacepanel-title"), "Fire hot spot");
  assert.deepEqual(await page.locator("#spacepanel-facts dt").allTextContents(),
    ["Seen", "Satellite", "Confidence", "Fire power", "Day or night", "Where"]);
  const facts = await pairs("#spacepanel-facts");
  assert.match(facts.Seen, /^\d{1,2} [A-Z][a-z]{2} \d\d:\d\d UTC \(.+ ago\)$/);
  assert.match(facts.Satellite, /^NOAA-2[01] \(VIIRS\)$/);
  assert.match(facts.Confidence, /^(Normal|High)$/);
  assert.match(facts["Fire power"], /^[\d.,]+ MW$/);
  assert.match(facts["Day or night"], /^(Day|Night)$/);
  assert.match(facts.Where, /^\d+\.\d{4}° [NS], \d+\.\d{4}° [EW]$/);
  assert.match(await text("#spacepanel-more"), /^And \d+ more hot spots? near here; zoom in to see each\.$/);
  assert.ok(await page.isHidden("#spacepanel-raw"));
  assert.match(await text("#spacepanel-note"), /can include gas flares, volcanoes and factories/);
  assert.equal(await text("#spacepanel-credit"), "Source: Fire hot spots: NASA FIRMS.");
  await save("d-fires-details");
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await latest("space:select")) === null, "Esc did not close the hot spot's card");
  // From zoom 5 every hot spot is drawn.
  await goTo(page, 25, -8, 5.5);
  await until(async () => (await probe()).fires.drawn === 300, async () => `drawn: ${JSON.stringify((await probe()).fires)}`);
  assert.equal((await probe()).fires.zoomStep, 2);
  await goTo(page, -60, 20, 2.2);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("e: Volcanic ash: three warnings (the duplicates gone), their labels, the card's notes, the full warning on a click", async () => {
  await press("ash", true);
  await until(async () => (await probe()).ash.ids.length === 3, async () => `ash: ${JSON.stringify((await probe()).ash)}`);
  const space = (await engineAsk("GET", "/api/space")).body;
  assert.equal(space.ash.duplicates, 2);
  assert.deepEqual(space.ash.areas.map((area) => area.name).sort(), ["Ebeko", "Semeru", "Sheveluch"]);
  const seen = await probe();
  assert.ok(seen.ash.labels.some((label) => /^Ash: Sheveluch\nGround to FL250, until \d\d:\d\d UTC$/.test(label)),
    seen.ash.labels.join(" | "));
  assert.ok(seen.ash.labels.some((label) => /^Ash: Semeru\nFL100 to FL180, until \d\d:\d\d UTC$/.test(label)));
  assert.deepEqual(seen.order.filter((id) => /^ash-/.test(id)), ["ash-areas-fill", "ash-areas-line"]);
  await until(async () => (await deckLayers()).some((one) => one.id === "space-ash-labels"), "no ash labels drawn");
  const deck = await deckLayers();
  for (const id of ["space-ash-marks", "space-ash-labels"]) {
    assert.deepEqual(deck.find((one) => one.id === id), { id, billboard: true, pickable: true });
  }
  await openCard();
  assert.equal(await text(LINES("ash")), "3 ash warnings in force.");
  assert.deepEqual(await page.locator('#space .space-row[data-layer="ash"] .space-note').allTextContents(), [
    "An aviation warning of an ash cloud area, not a forecast of where ash falls.",
    "Click an area's mark or label for the full warning."]);
  assert.equal(await text("#space-credit"), "Fire hot spots: NASA FIRMS. Volcanic ash: NOAA Aviation Weather Center.");
  await fold();
  // Sheveluch's mark: the hover card, then its card with the full warning folded.
  const where = seen.ash.at[seen.ash.labels.findIndex((label) => label.startsWith("Ash: Sheveluch"))];
  await goTo(page, where[0], where[1] + 0.5, 5);
  await save("e-ash-map");
  const at = await onScreen(where[0], where[1]);
  await pointAt(at);
  await until(async () => (await latest("space:hover"))?.id?.startsWith("a:"), "the pointer on the ash mark gave no hover");
  await page.waitForSelector("#hover-card", { state: "visible" });
  assert.equal(await text("#hover-card .card-name"), "Ash: Sheveluch");
  assert.equal((await pairs("#hover-card")).Heights, "From the ground to FL250 (about 7,600 m)");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await attr("#details", "data-form")) === "space" && await page.isVisible("#spacepanel-form"),
    "the click did not open the ash warning's card");
  assert.equal(await text("#spacepanel-title"), "Ash: Sheveluch");
  assert.equal(await text("#spacepanel-kind"), "Volcanic ash warning for aviation");
  assert.deepEqual(await page.locator("#spacepanel-facts dt").allTextContents(), ["Heights", "Valid", "From", "Issued by", "Moving"]);
  const facts = await pairs("#spacepanel-facts");
  assert.equal(facts.Heights, "From the ground to FL250 (about 7,600 m)");
  assert.match(facts.Valid, /^Until \d{1,2} [A-Z][a-z]{2} \d\d:\d\d UTC \(.+ left\)$/);
  assert.equal(facts["Issued by"], "Petropavlovsk-Kamchatsky (UHPP)");
  assert.equal(facts.Moving, "Towards the east at 20 knots");
  assert.match(await text("#spacepanel-note"), /^An aviation warning of an ash cloud area, not a forecast of where ash falls\.$/);
  assert.equal(await text("#spacepanel-raw summary"), "Full warning text");
  assert.equal(await page.evaluate(() => document.getElementById("spacepanel-raw").open), false);
  assert.ok(await page.isHidden("#spacepanel-raw-text"));
  await page.click("#spacepanel-raw summary");
  assert.equal(await page.evaluate(() => document.getElementById("spacepanel-raw").open), true);
  assert.match(await text("#spacepanel-raw-text"), /VA ERUPTION MT SHEVELUCH .* SFC\/FL250 MOV E 20KT/);
  await save("e-ash-details");
  // The layer off: the card closes with it.
  await press("ash", false);
  await until(async () => (await latest("space:select")) === null, "the ash card stayed open with the layer off");
  await until(() => page.isHidden("#spacepanel-form"), "the ash card is still on show");
  assert.deepEqual((await probe()).ash.ids, []);
  // Clouds first, then the ash, and again after a reload (both remembered): in every look the ash lies over the
  // clouds, and the clouds under the airports.
  await press("clouds", true);
  await until(async () => (await order()).clouds >= 0, "no clouds");
  await press("ash", true);
  const stacked = async (when) => {
    await until(async () => (await order()).ash >= 0 && (await order()).clouds >= 0, `${when}: the clouds or the ash not drawn`);
    const where = await order();
    assert.ok(where.infra < Infinity, `${when}: no airport layers in this look ${JSON.stringify(where)}`);
    assert.ok(where.clouds < where.ash && where.ash < where.infra,
      `${when}: want clouds < ash < airports, got ${JSON.stringify(where)}`);
  };
  await stacked("clouds then ash");
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await stacked("after a reload");
  for (const look of ["satellite", "terrain", "seabed", "ops"]) {
    await chooseLook(look);
    await stacked(look);
  }
  await press("clouds", false);
  await goTo(page, -60, 20, 2.2);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("h: ships still win over the hot spots, and bare map still reaches the countries", async () => {
  await engineAsk("POST", "/api/test/space", { mode: "many" });
  await until(async () => (await probe()).fires.count === 200000, async () => `fires: ${JSON.stringify((await probe()).fires)}`, 60000);
  if ((await engineState()).layers.ships !== true) {
    await page.evaluate(() => window.__maats.bus.emit("layers:set", { ships: true }));
  }
  await until(async () => [...items.values()].filter((item) => item[1] === 0).length > 100, "the made-up ships did not come");
  // A ship in the made-up clump of hot spots off Rotterdam, alone among the ships, with a hot spot under it.
  let ship = null;
  for (const item of items.values()) {
    if (item[1] !== 0 || Math.hypot(item[2] - 51.95, (item[3] - 4.05) * 0.62) > 0.3) continue;
    await goTo(page, item[3], item[2], 7.5);
    const lone = await page.evaluate((id) => {
      const { map, fleet } = window.__maats;
      const here = map.project(fleet.positionOf(id));
      const all = fleet.overlay.pickMultipleObjects({ x: here.x, y: here.y, radius: 3, depth: 40 });
      const others = fleet.overlay.pickObjects({ x: here.x - 30, y: here.y - 30, width: 60, height: 60 })
        .filter((one) => one.layer && !/^space-/.test(one.layer.id));
      return { fire: all.some((one) => one.layer?.id === "space-fires"), others: others.length };
    }, item[0]);
    if (lone.fire && lone.others <= 1) {
      ship = item[0];
      break;
    }
  }
  assert.ok(ship, "no made-up ship lies alone over a hot spot");
  const at = await page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const corner = map.getContainer().getBoundingClientRect();
    const here = map.project(fleet.positionOf(id));
    return { x: corner.left + here.x, y: corner.top + here.y };
  }, ship);
  await pointAt(at);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:hover")?.id ?? null)) === ship,
    "the ship's hover card did not come");
  assert.equal(await latest("space:hover"), null, "a hot spot took the hover from the ship");
  await page.mouse.click(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select")?.id ?? null)) === ship,
    "the click did not choose the ship");
  await sleep(500);
  assert.equal(await latest("space:select"), null, "the click on the ship chose a hot spot too");
  await save("h-ship-wins");
  await pointerAway();
  await page.keyboard.press("Escape");
  await until(async () => (await latest("fleet:select")) === null, "Esc did not let the ship go");
  // Bare land with no hot spot near (the made-up South Africa): the countries still hear the pointer.
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { countries: true }));
  await goTo(page, 22, -29, 4);
  await until(async () => (await page.evaluate(() => window.__maats.countries.probe().state)) === "fake", "no countries");
  await mapSettled(page);
  const bare = await onScreen(20, -30);
  assert.equal((await page.evaluate(() => window.__maats.spaceFires(100000)))
    .filter((spot) => Math.abs(spot.lon - 20) < 3 && Math.abs(spot.lat + 30) < 3).length, 0, "a hot spot lies there");
  await pointAt(bare);
  await until(async () => (await page.evaluate(() => window.__maats.countries.probe().hovered)) === "ZA",
    async () => `bare land under the pointer did not reach the countries: ${JSON.stringify(await page.evaluate(() => window.__maats.countries.probe()))}`);
  assert.equal(await latest("space:hover"), null);
  await pointerAway();
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { countries: false }));
  await engineAsk("POST", "/api/test/space", { mode: "normal" });
  await until(async () => (await probe()).fires.count === 300, "the hot spots did not go back to the normal ones", 30000);
  await goTo(page, -60, 20, 2.2);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("i: on the globe with all four on, the layers are there and nothing goes wrong", async () => {
  for (const layer of ["clouds", "fires", "ash", "aurora"]) await press(layer, true);
  await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "globe", "no globe");
  await pointerAway();
  await mapSettled(page);
  const seen = await probe();
  assert.equal(seen.clouds.layer, true);
  assert.equal(seen.aurora.layer, true);
  await until(async () => (await probe()).fires.count > 0 && (await probe()).ash.ids.length > 0, "no fires or ash on the globe");
  await until(async () => (await deckLayers()).some((one) => one.id === "space-ash-labels"), "no ash labels on the globe");
  const deck = await deckLayers();
  for (const id of ["space-fires", "space-ash-marks", "space-ash-labels"]) {
    assert.equal(deck.find((one) => one.id === id)?.billboard, true, `${id} does not face the viewer on the globe`);
  }
  await save("i-globe");
  await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === "mercator", "still a globe");
  await press("fires", false);
  await press("ash", false);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("j: trouble, nothing there and busy: the card says so and the map goes on", async () => {
  await press("clouds", true);
  await press("aurora", true);
  await engineAsk("POST", "/api/test/space", { mode: "trouble" });
  await until(async () => /The service did not answer\. Trying again in 2 min\./.test(await text(LINES("clouds"))),
    async () => `the clouds' lines say ${await text(LINES("clouds"))}`);
  await until(async () => /The service did not answer\. Trying again in 2 min\./.test(await text(LINES("aurora"))),
    async () => `the aurora's lines say ${await text(LINES("aurora"))}`);
  assert.equal(await page.locator(`${LINES("clouds")} [data-warn="true"]`).count(), 1);
  await save("j-trouble", page.locator("#space"));
  await engineAsk("POST", "/api/test/space", { mode: "empty" });
  await until(async () => /^Clouds: Pacific not available now, Americas \d\d:\d\d, Asia \d\d:\d\d UTC/.test(await text(LINES("clouds"))),
    async () => `the clouds' lines say ${await text(LINES("clouds"))}`);
  assert.match(await text(LINES("clouds")), /Europe, Africa and the Indian Ocean: \d\d:00 UTC, hourly, about \d+ min old\.$/);
  await engineAsk("POST", "/api/test/space", { mode: "busy" });
  const stamp = (await probe()).clouds.tiles.split("/")[5];
  const busy = await engineAsk("GET", `/space/clouds/${stamp}/1/0/0.png`);
  assert.equal(busy.status, 503);
  assert.equal(busy.cache, "no-store");
  await goTo(page, -100, 10, 3.3);
  await sleep(1500);
  await goTo(page, -60, 20, 2.2);
  await engineAsk("POST", "/api/test/space", { mode: "normal" });
  await until(async () => /^Clouds: Pacific \d\d:\d\d/.test(await text(LINES("clouds"))), "the clouds did not come back");
  await mapSettled(page);
  // The busy tiles' 503s, on purpose: each one a From satellites tile, and the browser's own line for it.
  const busyOnes = errors.filter((error) => /^503 for /.test(error));
  assert.ok(busyOnes.length > 0 && busyOnes.every((error) => /^503 for http:\/\/127\.0\.0\.1:\d+\/space\/(clouds|aurora)\//.test(error)),
    busyOnes.join(", "));
  const rest = errors.filter((error) => !/^503 for /.test(error)
    && error !== "Failed to load resource: the server responded with a status of 503 (Service Unavailable)");
  errors.splice(0, errors.length, ...rest);
  assert.ok(await page.evaluate(() => window.__maats.map.loaded()));
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("k: the button fits in the bottom strip and the open card inside the map at 1920 x 1080, 1366 x 768 and 1000 x 560, over nothing else, and over the Travel advice panel when that is on", async () => {
  // All four on: the button at its widest (four dots).
  for (const layer of ["clouds", "fires", "ash", "aurora"]) await press(layer, true);
  await until(async () => (await page.locator("#space-dots .space-dot").count()) === 4, "the button has not four dots");
  await press("radio", true);
  await page.evaluate(() => window.__maats.bus.emit("layers:set", { temperature: true }));
  await page.waitForSelector("#wxcard", { state: "visible" });
  for (const size of [{ width: 1920, height: 1080 }, VIEWPORT, SMALL]) {
    await page.setViewportSize(size);
    await sleep(400);
    await fold();
    const box = await rectOf("#map");
    // The button, its dots in it, stands in the strip between Feeds (and Latest) and "Credits", pushing nothing out.
    const strip = await rectOf("#strip-bottom");
    const button = await rectOf("#space-button");
    const credits = await rectOf("#credits-button");
    const feeds = await rectOf("#feeds");
    const latest = await rectOf("#news");
    const dots = await rectOf("#space-dots");
    assert.ok(button && inside(button, strip), `${size.width}: the button ${JSON.stringify(button)} is not inside the strip ${JSON.stringify(strip)}`);
    assert.ok(dots && inside(dots, button), `${size.width}: the dots are not inside the button`);
    // Its words: "From satellites", or just "Satellites" at 1250 px and less; never none.
    const words = await page.evaluate(() => document.getElementById("space-button-words").innerText.trim());
    assert.equal(words, size.width <= 1250 ? "Satellites" : "From satellites", `${size.width}: the button's words`);
    assert.equal(await attr("#space-button", "aria-label"), "From satellites, on: Live clouds, Fire hot spots, Volcanic ash, Aurora",
      `${size.width}: the button's name`);
    assert.ok(credits && inside(credits, strip) && credits.left >= button.right - 0.5 && credits.right - credits.left > 30,
      `${size.width}: "Credits" ${JSON.stringify(credits)} is pushed out by the button ${JSON.stringify(button)}`);
    assert.ok(Math.max(feeds.right, latest?.right ?? 0) <= button.left + 0.5, `${size.width}: Feeds or Latest runs under the button`);
    assert.ok(await page.evaluate(() => {
      const bar = document.getElementById("strip-bottom");
      return bar.scrollWidth <= bar.clientWidth + 1;
    }), `${size.width}: the bottom bar does not fit with the button in it`);
    assert.equal(await rectOf("#space"), null, `${size.width}: something of the folded card lies over the map`);
    await openCard();
    assert.equal(await attr("#space-button", "aria-expanded"), "true");
    const body = await rectOf("#space-body");
    assert.ok(inside(body, box), `${size.width}: the card ${JSON.stringify(body)} is not inside the map ${JSON.stringify(box)}`);
    for (const other of ["#tracking", "#wxcard", "#advisories", "#strip-bottom", "#races-note"]) {
      const there = await rectOf(other);
      if (there) assert.ok(!overlaps(body, there), `${size.width}: the card lies over ${other}`);
    }
    const scroll = await page.evaluate(() => {
      const body = document.getElementById("space-body");
      return { overflow: getComputedStyle(body).overflowY, scrolls: body.scrollHeight > body.clientHeight + 1 };
    });
    assert.equal(scroll.overflow, "auto");
    await save(`k-${size.width}`);
    if (size === SMALL) {
      // The open card scrolls inside itself; its last line can be reached.
      await page.evaluate(() => { const body = document.getElementById("space-body"); body.scrollTop = body.scrollHeight; });
      const credit = await rectOf("#space-credit");
      assert.ok(credit.bottom <= body.bottom + 1, "the credit line cannot be scrolled to");
    }
  }
  // With Travel advice on, its panel stands over the top right of the map: the open card stands over it, and its
  // fold button and every switch can be pointed at.
  await page.evaluate(() => window.__maats.bus.emit("layers:set", { advisories: true }));
  await until(async () => (await engineState()).layers.advisories === true, "Travel advice did not go on");
  await page.waitForSelector("#advisories", { state: "visible" });
  for (const size of [{ width: 1920, height: 1080 }, VIEWPORT, SMALL]) {
    await page.setViewportSize(size);
    await sleep(400);
    await fold();
    await openCard();
    const missed = await page.evaluate(() => [...document.querySelectorAll("#space-fold, #space .space-switch")]
      .filter((one) => one.getClientRects().length > 0)
      .map((one) => {
        one.scrollIntoView({ block: "nearest" });
        const box = one.getBoundingClientRect();
        const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        if (hit && one.contains(hit)) return null;
        return `${one.id || one.textContent.trim().slice(0, 30)} -> ${hit ? hit.id || hit.className : "nothing"}`;
      })
      .filter(Boolean));
    assert.deepEqual(missed, [], `${size.width}: parts of the open card cannot be pointed at with Travel advice on`);
    await fold();
  }
  await page.evaluate(() => window.__maats.bus.emit("layers:set", { advisories: false }));
  await until(async () => (await engineState()).layers.advisories === false, "Travel advice did not go off");
  await page.waitForSelector("#advisories", { state: "hidden" });
  await page.setViewportSize(VIEWPORT);
  await page.evaluate(() => window.__maats.bus.emit("layers:set", { temperature: false }));
  await page.waitForSelector("#wxcard", { state: "hidden" });
  await press("radio", false);
  await fold();
  await allOff();
  await until(async () => {
    const { timers } = await probe();
    return timers.ageTimer === null && timers.safetyNet === null;
  }, "timers still run with all off");
  assert.deepEqual((await probe()).order, []);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("l: with 200,000 hot spots (about as many as both real files may hold on a busy day) and all four layers on, panning is about as smooth as with them off", async () => {
  await engineAsk("POST", "/api/test/space", { mode: "many" });
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([250, 0], { duration: 1500 });
    setTimeout(() => map.panBy([-250, 0], { duration: 1500 }), 1550);
  });
  const measureOnce = async (zoom) => {
    await goTo(page, 20, 0, zoom);
    await pointerAway();
    await sleep(400);
    await pan();
    return frameTimes(page, 3);
  };
  const better = (one, other) => (!one || other.median < one.median ? other : one);
  const results = { off: {}, on: {} };
  for (let round = 0; round < 2; round++) {
    for (const on of [false, true]) {
      if (on) {
        for (const layer of ["clouds", "fires", "ash", "aurora"]) await press(layer, true);
        await until(async () => (await probe()).fires.count === 200000, async () => `fires: ${JSON.stringify((await probe()).fires)}`, 60000);
        await until(async () => (await probe()).clouds.layer && (await probe()).aurora.layer, "the pictures are not drawn");
      } else {
        await allOff();
      }
      await fold();
      for (const zoom of [2, 5]) {
        const key = `z${zoom}`;
        results[on ? "on" : "off"][key] = better(results[on ? "on" : "off"][key], await measureOnce(zoom));
        if (on) {
          const { fires } = await probe();
          assert.equal(fires.count, 200000);
          if (zoom === 2) assert.ok(fires.drawn < 200000 && fires.drawn <= 64800, `not thinned at zoom 2: ${fires.drawn}`);
          else assert.equal(fires.drawn, 200000, "not every hot spot drawn at zoom 5");
        }
      }
    }
  }
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms, ${one.frames} frames`;
  for (const key of ["z2", "z5"]) {
    console.log(`frames panning at ${key}: off ${said(results.off[key])}; all four on ${said(results.on[key])}`);
    assert.ok(results.on[key].median <= results.off[key].median + 4,
      `${key}: ${results.on[key].median.toFixed(1)} ms with the layers against ${results.off[key].median.toFixed(1)} ms without`);
    assert.ok(results.on[key].median <= 25, `${key}: ${results.on[key].median.toFixed(1)} ms with the layers`);
  }
  await save("l-many");
  await allOff();
  await engineAsk("POST", "/api/test/space", { mode: "normal" });
  await goTo(page, -60, 20, 2.2);
  assert.deepEqual(realErrors(), []);
  noExternal();
});

test("n: with every other layer on at 1366 x 768 the Feeds pop-up cuts no row's name, and From satellites keeps its words", async () => {
  await page.setViewportSize(VIEWPORT);
  await allOff();
  await fold();
  const was = (await engineState()).layers;
  const everything = { ships: true, planes: true, weather: true, temperature: true, news: true, hazards: true, cameras: true,
    markets: true, races: true, advisories: true };
  // (The rows are read in the open Feeds pop-up; the button in the bottom bar.)
  const strip = () => page.evaluate(() => {
    const shown = (node) => node.getClientRects().length > 0 && getComputedStyle(node).display !== "none";
    const lights = [...document.querySelectorAll("#sources li")];
    const cut = lights.filter((li) => [...li.querySelectorAll(".source-label")].filter(shown)
      .some((words) => words.scrollWidth > words.clientWidth + 1)).map((li) => li.textContent.trim());
    const button = document.getElementById("space-button");
    return { lights: lights.length, cut,
      words: shown(document.getElementById("space-button-words")) ? document.getElementById("space-button-words").innerText.trim() : null,
      icon: shown(document.getElementById("space-button-icon")),
      width: button.getBoundingClientRect().width, name: button.getAttribute("aria-label") };
  });
  // The usual layers: the button keeps its words, and the pop-up cuts no name.
  await page.evaluate(() => window.__maats.bus.emit("layers:set", { ships: true, planes: true, weather: true }));
  await until(async () => (await strip()).lights >= 3, "the rows did not settle");
  await reveal(page, "#sources");
  let seen = await strip();
  assert.ok(seen.words === "From satellites" && !seen.icon && seen.cut.length === 0, `usual layers: ${JSON.stringify(seen)}`);
  // Every other layer on: still no row's name cut, and the button keeps its words beside its dots.
  await page.evaluate((layers) => window.__maats.bus.emit("layers:set", layers), everything);
  await until(async () => (await strip()).lights >= 10, async () => `not every row came: ${JSON.stringify(await strip())}`);
  await sleep(800);
  seen = await strip();
  assert.deepEqual(seen.cut, [], `names cut with every other layer on: ${JSON.stringify(seen)}`);
  assert.equal(seen.words, "From satellites", `the button's words: ${JSON.stringify(seen)}`);
  assert.ok(seen.name && seen.name.startsWith("From satellites"), `the button's name: ${seen.name}`);
  const button = await rectOf("#space-button");
  const credits = await rectOf("#credits-button");
  assert.ok(inside(button, await rectOf("#strip-bottom")) && credits.left >= button.right - 0.5);
  await save("n-everything-1366");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#feeds-popup", { state: "hidden" });
  // Back as it was.
  const back = Object.fromEntries(Object.keys(everything).map((layer) => [layer, was[layer] ?? false]));
  await page.evaluate((layers) => window.__maats.bus.emit("layers:set", layers), back);
  await until(async () => { const now = (await engineState()).layers; return Object.keys(back).every((layer) => now[layer] === back[layer]); },
    "the layers did not go back");
  assert.deepEqual(realErrors(), []);
  noExternal();
});
