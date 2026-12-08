// The weather maps in the window (docs/ARCHITECTURE.md, "Weather maps"): the
// real page in headless Edge against the real engine with --source fake, in a
// scratch data folder of its own: a COPY of the test pack's fonts, symbols and
// small street map (world-z5), and the made-up terrain pack of
// tests/helpers/tinypacks.py, so that all five looks can be drawn. The
// engine's made-up weather fields are worked out from the place and the hour;
// nothing is fetched from NOAA or anywhere else, and nothing is written to
// tests/data. The folder is deleted at the end.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/weathermaps/.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, pictureFacts, PYTHON, ROOT, shot, sleep,
  startTestEngine, stopEngine, TEST_HOME,
} from "./harness.mjs";

const FOLDER = "weathermaps";
const VIEWPORT = { width: 1366, height: 768 };
const LOOKS = ["ops", "dark", "light", "neon", "terrain"];
const TEST_WORDS = "Test data: made up by Planeteer - MAATS, from nobody.";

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
const attr = (selector, name) => page.getAttribute(selector, name);
const drawn = () => page.evaluate(() => window.__maats.wxmaps());
const wx = () => page.evaluate(() => window.__maats.bus.latest("wxmaps"));
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const SWITCH = (layer) => `#toolbar-right button[data-wxmap="${layer}"]`;

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

/** What lies over the colours: every place name and border must come after the weather layer. */
const layerOrder = () => page.evaluate(() => {
  const { map } = window.__maats;
  const order = map.getLayersOrder();
  const at = order.indexOf("wxmap");
  const kinds = order.map((id) => ({ id, type: map.getLayer(id).type }));
  return {
    at,
    namesBelow: kinds.slice(0, Math.max(0, at)).filter((layer) => layer.type === "symbol").map((layer) => layer.id),
    bordersBelow: kinds.slice(0, Math.max(0, at)).filter((layer) => /^boundaries/.test(layer.id)).map((layer) => layer.id),
    namesAbove: kinds.slice(at + 1).filter((layer) => layer.type === "symbol").length,
  };
});

async function chooseLook(id) {
  await page.click(`#toolbar-right button[data-style="${id}"]`);
  await until(async () => (await look())?.style === id, async () => `the map draws ${JSON.stringify(await look())}`);
  await mapSettled(page);
}

async function mapOn(layer) {
  if ((await attr(SWITCH(layer), "aria-pressed")) !== "true") await page.click(SWITCH(layer));
  await until(async () => ((now) => now?.layer === layer && now.loaded)(await drawn()),
    async () => `the ${layer} map is not drawn: ${JSON.stringify(await drawn())}`);
  await mapSettled(page);
}

async function bothOff() {
  for (const layer of ["temperature", "rain"]) {
    if ((await attr(SWITCH(layer), "aria-pressed")) === "true") await page.click(SWITCH(layer));
  }
  await until(async () => (await drawn()) === null, "a weather map is still drawn");
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-wxmaps-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"),
    "terrain-z7:terrain:7"], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors } = await openPage(browser, port, VIEWPORT, prepare));
  await goTo(page, 10, 30, 2.2);
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: two switches under 'Weather maps' in the right toolbar, keys H and U, both off; nothing drawn, no card", async () => {
  assert.equal(await text("#wxmaps-label"), "Weather maps");
  for (const [layer, words, key] of [["temperature", "Temperature", "H"], ["rain", "Rain", "U"]]) {
    assert.equal(await text(`${SWITCH(layer)} .tool-label`), words);
    assert.equal(await attr(SWITCH(layer), "aria-pressed"), "false");
    assert.equal(await attr(SWITCH(layer), "data-keys"), key);
    assert.equal(await attr(SWITCH(layer), "aria-keyshortcuts"), key);
    // (Rain's tip names the radar too since round W2: tests/window/windradar.test.mjs.)
    assert.match(await attr(SWITCH(layer), "data-tip"), /forecast map \(NOAA GFS\)(, or the rain radar \(RainViewer\))?, under the place names/);
  }
  assert.equal(await drawn(), null);
  assert.ok(await page.isHidden("#wxcard"));
  const state = await engineState();
  assert.equal(state.layers.temperature, false);
  assert.equal(state.layers.rain, false);
  const entry = state.sources.find((source) => source.id === "fake-gfs");
  assert.equal(entry.state, "off");
  // The right toolbar still fits, gear and all.
  const fits = await page.evaluate(() => {
    const bar = document.getElementById("toolbar-right");
    return bar.scrollHeight <= bar.clientHeight;
  });
  assert.ok(fits, "the right toolbar no longer fits at 1366 x 768");
  await shot(page, FOLDER, "a-switches", page.locator("#toolbar-right"));
});

test("b: Temperature draws a colour map under the names and borders, with its card", async () => {
  await chooseLook("ops");
  const plain = await shot(page, FOLDER, "b-ops-without", page.locator("#map"));
  await mapOn("temperature");
  assert.equal(await attr(SWITCH("temperature"), "aria-pressed"), "true");
  const probe = await drawn();
  assert.match(probe.tiles, new RegExp(`^http://127\\.0\\.0\\.1:${port}/wx/map/temperature/\\d{10}/\\d+/\\{z\\}/\\{x\\}/\\{y\\}\\.png$`));
  assert.equal(probe.opacity, 0.6);
  const order = await layerOrder();
  assert.ok(order.at > 0, "the colours are not in the style");
  assert.deepEqual(order.namesBelow, []);
  assert.deepEqual(order.bordersBelow, []);
  assert.ok(order.namesAbove > 0);
  const coloured = await shot(page, FOLDER, "b-ops-temperature", page.locator("#map"));
  const facts = await pictureFacts(page, coloured, plain);
  assert.ok(facts.changed > 0.5, `the colours changed only ${(facts.changed * 100).toFixed(0)}% of the map`);
  // The card.
  assert.ok(await page.isVisible("#wxcard"));
  assert.equal(await text("#wxcard-title"), "Temperature forecast");
  assert.equal(await text("#wxcard-ticks"), "-40-200 2040".replace(/ /g, ""));
  assert.equal(await text("#wxcard-unit"), "°C");
  assert.match(await text("#wxcard-when"), /^\w{3} \d\d:\d\d, now$/);
  assert.match(await text("#wxcard-run"), /^GFS run (00|06|12|18) UTC, valid (\w{3} )?\d\d:\d\d your time$/);
  assert.equal(await text("#wxcard-age"), "Downloaded just now");
  assert.equal(await text("#wxcard-credit"), TEST_WORDS);
  assert.equal(await text("#wxcard-opacity-value"), "60%");
  assert.ok(await page.isHidden("#start-hint"));
  await shot(page, FOLDER, "b-card", page.locator("#wxcard"));
});

test("c: Rain switches Temperature off (one colour map at a time); pressed again, it goes, with its card", async () => {
  await page.mouse.move(683, 400);
  await page.keyboard.press("u");
  await until(async () => (await drawn())?.layer === "rain", "the rain map is not drawn");
  await mapSettled(page);
  assert.equal(await attr(SWITCH("temperature"), "aria-pressed"), "false");
  assert.equal(await attr(SWITCH("rain"), "aria-pressed"), "true");
  const state = await engineState();
  assert.equal(state.layers.temperature, false);
  assert.equal(state.layers.rain, true);
  assert.equal(await text("#wxcard-title"), "Rain and snow forecast");
  assert.equal(await text("#wxcard-unit"), "mm/h");
  assert.equal(await text("#wxcard-ticks"), "0.1152010 0".replace(/ /g, ""));
  assert.equal(await page.evaluate(() => window.__maats.map.getLayersOrder().filter((id) => id === "wxmap").length), 1);
  await shot(page, FOLDER, "c-ops-rain", page.locator("#map"));
  await page.keyboard.press("u");
  await until(async () => (await drawn()) === null, "the rain map stayed");
  assert.ok(await page.isHidden("#wxcard"));
  assert.equal(await page.evaluate(() => window.__maats.map.getSource("wxmap")), undefined);
  await page.keyboard.press("h");
  await until(async () => (await drawn())?.layer === "temperature", "H did not bring the temperature map");
  await page.keyboard.press("h");
  await until(async () => (await drawn()) === null, "H did not take the temperature map away");
});

test("d: on all five looks the colours stay under the names and borders, and a change of look keeps them", async () => {
  for (const layer of ["temperature", "rain"]) {
    await mapOn(layer);
    for (const id of LOOKS) {
      await chooseLook(id);
      await until(async () => (await drawn())?.loaded, `the ${layer} map is not drawn on ${id}`);
      const order = await layerOrder();
      assert.ok(order.at > 0, `${layer} on ${id}: the colours are gone`);
      assert.deepEqual(order.namesBelow, [], `${layer} on ${id}: names under the colours`);
      assert.deepEqual(order.bordersBelow, [], `${layer} on ${id}: borders under the colours`);
      assert.ok(order.namesAbove > 0, `${layer} on ${id}: no names over the colours`);
      // The Light look's pale grey country names are darkened over the colours; the other looks keep their own.
      const ink = (await drawn()).countryInk;
      if (id === "light") assert.equal(ink, "#3d3d3d", `${layer} on light: the country names keep their pale grey`);
      else assert.notEqual(ink, "#3d3d3d", `${layer} on ${id}: the country names were changed`);
      await mapSettled(page);
      await shot(page, FOLDER, `d-${id}-${layer}`, page.locator("#map"));
    }
  }
  // Close in, where the names are many: Europe at zoom 4 on the light look.
  await chooseLook("light");
  await goTo(page, 12, 48, 4.2);
  await shot(page, FOLDER, "d-light-rain-europe", page.locator("#map"));
  await mapOn("temperature");
  await shot(page, FOLDER, "d-light-temperature-europe", page.locator("#map"));
  // Switched off on the Light look: its country names get their own grey back.
  await bothOff();
  assert.equal(await page.evaluate(() => window.__maats.map.getPaintProperty("places_country", "text-color")), "#a3a3a3");
  await chooseLook("ops");
  await goTo(page, 10, 30, 2.2);
});

test("e: the time slider: +24 h shows that step's map and says when it is for", async () => {
  await mapOn("temperature");
  const first = (await drawn()).tiles;
  const steps = (await wx()).steps;
  assert.equal(steps.length, 17);
  await page.focus("#wxcard-time");
  for (let k = 0; k < 8; k++) await page.keyboard.press("ArrowRight");
  await until(async () => (await wx()).ahead === 24, "the engine was not asked for +24 h");
  await until(async () => ((now) => now?.tiles.includes(`/${steps[8].hour}/`) && now.loaded)(await drawn()),
    async () => `the +24 h map is not drawn: ${JSON.stringify(await drawn())}`);
  assert.notEqual((await drawn()).tiles, first);
  assert.match(await text("#wxcard-when"), /^\w{3} \d\d:\d\d, in 2[345] h$/);
  assert.equal(await attr("#wxcard-time", "aria-valuetext"), await text("#wxcard-when"));
  await mapSettled(page);
  await shot(page, FOLDER, "e-plus-24h", page.locator("#map"));
  await page.keyboard.press("Home");
  await until(async () => (await wx()).ahead === 0, "the slider did not go back to now");
  await until(async () => (await drawn())?.tiles === first, "the map did not go back to now");
  assert.match(await text("#wxcard-when"), /, now$/);
});

test("f: the legend follows Settings' units, and the opacity slider is saved", async () => {
  await mapOn("temperature");
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { units: "imperial" }));
  await until(async () => (await text("#wxcard-unit")) === "°F", "the legend did not turn to °F");
  assert.equal(await text("#wxcard-ticks"), "-40-43268104");
  await page.click(SWITCH("rain"));
  await until(async () => (await text("#wxcard-unit")) === "in/h", "the rain legend did not turn to in/h");
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { units: "metric" }));
  await until(async () => (await text("#wxcard-unit")) === "mm/h", "the legend did not turn back");
  await page.click(SWITCH("temperature"));
  await until(async () => (await drawn())?.layer === "temperature", "temperature again");
  await page.$eval("#wxcard-opacity", (input) => {
    input.value = "30";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  assert.equal(await text("#wxcard-opacity-value"), "30%");
  await until(async () => (await drawn())?.opacity === 0.3, "the map's opacity did not follow");
  await until(async () => (await engineState()).settings.wxmap_opacity === 30, "the opacity was not saved");
  await mapSettled(page);
  await shot(page, FOLDER, "f-opacity-30", page.locator("#map"));
  await page.$eval("#wxcard-opacity", (input) => {
    input.value = "60";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await until(async () => (await engineState()).settings.wxmap_opacity === 60, "the opacity was not saved back");
});

test("g: the credits: the card, the bottom strip's light and the credits panel's Weather group", async () => {
  await mapOn("temperature");
  assert.equal(await text("#wxcard-credit"), TEST_WORDS);
  await until(async () => (await attr('#sources li[data-source="fake-gfs"]', "data-state")) === "live",
    "the weather maps' light is not lit");
  // The real source's credit (made up here, as the engine sends it with --source live) is on the card,
  // never in the strip, where it cut the lights at 1366 x 768 on Terrain.
  const kept = await page.evaluate(() => {
    const { bus } = window.__maats;
    const state = bus.latest("state");
    bus.emit("state", { ...state, sources: state.sources.map((source) => (source.id === "fake-gfs"
      ? { ...source, id: "gfs", credit: "Forecast based on NOAA GFS data", link: "https://registry.opendata.aws/noaa-gfs-bdp-pds/" }
      : source)) });
    const words = document.getElementById("credits-kept").textContent;
    bus.emit("state", state);
    return words;
  });
  assert.doesNotMatch(kept, /NOAA/);
  assert.match(kept, /OpenStreetMap/);
  await page.click("#credits-button");
  await until(async () => (await attr("#credits-panel", "data-open")) === "true", "the credits panel did not open");
  assert.equal(await text('#credits-list section[data-group="weather"] li[data-source="fake-gfs"]'), TEST_WORDS);
  await shot(page, FOLDER, "g-credits", page.locator("#credits-panel"));
  await page.click("#credits-close");
});

test("h: a page opened while a map is on gets the colours and the card back", async () => {
  await mapOn("rain");
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await until(async () => (await drawn())?.layer === "rain", "the rain map did not come back after a reload");
  await until(async () => (await text("#wxcard-title")) === "Rain and snow forecast", "the card did not come back");
  await bothOff();
});

test("h2: when a time cannot be shown, the card says why in the warning colour and the map shows no other time", async () => {
  await mapOn("temperature");
  const good = await wx();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const none = { ...good.layers.temperature, hour: null, valid: null, tiles: null };
  const age = () => text("#wxcard-age");
  const warns = () => attr("#wxcard", "data-warn");
  // A time NOAA has not published yet (what the engine sends then, put on the bus as net.ts would).
  await page.evaluate((made) => window.__maats.bus.emit("wxmaps", made),
    { ...good, rev: good.rev + 1, layers: { ...good.layers, temperature: { ...none, problem: "missing", again: nowSeconds + 290 } } });
  await until(async () => (await age()) === "NOAA has not published this time yet. Trying again in 5 min.",
    async () => `the card says "${await age()}"`);
  assert.equal(await warns(), "true");
  await until(async () => (await drawn()) === null, "the picture of another time stayed on the map");
  await shot(page, FOLDER, "h2-card-missing", page.locator("#wxcard"));
  // NOAA failed with nothing on this PC: the engine's words, not "Loading" for ever.
  await page.evaluate((made) => window.__maats.bus.emit("wxmaps", made),
    { ...good, rev: good.rev + 2, run: null, run_at: null, steps: [], fetched: null, trouble: "NOAA has no recent forecast run",
      retry_at: nowSeconds + 60, layers: { ...good.layers, temperature: none } });
  await until(async () => (await age()) === "NOAA has no recent forecast run. Trying again in 1 min.",
    async () => `the card says "${await age()}"`);
  assert.equal(await warns(), "true");
  await shot(page, FOLDER, "h2-card-failed", page.locator("#wxcard"));
  // All well again.
  await page.evaluate((made) => window.__maats.bus.emit("wxmaps", made), { ...good, rev: good.rev + 3 });
  await until(async () => (await drawn())?.layer === "temperature", "the map did not come back");
  assert.equal(await warns(), "false");
  await bothOff();
});

test("i: the frame cost with the temperature map on, panning", async () => {
  await chooseLook("ops");
  await goTo(page, 10, 40, 3.5);
  const pan = () => page.evaluate(() => {
    const { map } = window.__maats;
    map.panBy([300, 120], { duration: 1800 });
    setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
  });
  await pan();
  const without = await frameTimes(page, 3.4);
  await mapSettled(page);
  await mapOn("temperature");
  await pan();
  const withMap = await frameTimes(page, 3.4);
  await mapSettled(page);
  console.log(`frames while panning, without a weather map: median ${without.median.toFixed(1)} ms, `
    + `99th ${without.p99.toFixed(1)} ms; with the temperature map: median ${withMap.median.toFixed(1)} ms, `
    + `99th ${withMap.p99.toFixed(1)} ms, worst ${withMap.worst.toFixed(1)} ms`);
  assert.ok(withMap.median <= 20, `median frame ${withMap.median.toFixed(1)} ms`);
  assert.ok(withMap.median <= without.median + 2,
    `the temperature map costs frames: ${withMap.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  await bothOff();
});

test("j: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
