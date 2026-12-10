// The wind and the rain radar in the window (docs/ARCHITECTURE.md, "Weather
// maps", round W2): the real page in headless Edge against the real engine
// with --source fake, in a scratch data folder of its own (a COPY of the test
// pack's fonts, symbols and small street map, and the made-up satellite and terrain
// packs of tests/helpers/tinypacks.py, so that every look can be drawn). The
// engine makes up a smooth wind field and the radar's frames and pictures;
// nothing is fetched from NOAA, RainViewer or anywhere else, and nothing is
// written to tests/data. The folder is deleted at the end.
//
// POST /api/open is answered by the test (204), so that no browser tab opens.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/windradar/.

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

const FOLDER = "windradar";
const VIEWPORT = { width: 1366, height: 768 };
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
const wind = () => page.evaluate(() => window.__maats.wind());
const drawn = () => page.evaluate(() => window.__maats.wxmaps());
const wx = () => page.evaluate(() => window.__maats.bus.latest("wxmaps"));
const look = () => page.evaluate(() => window.__maats.bus.latest("map:look"));
const counts = () => page.evaluate(() => window.__maats.bus.latest("fleet:counts"));
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const SWITCH = (layer) => `#toolbar-right button[data-wxmap="${layer}"]`;
const pointerAway = () => page.mouse.move(30, 690);

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function layer(key, on) {
  const id = { s: "ships", p: "planes" }[key];
  if ((await engineState()).layers[id] === on) return;
  await pointerAway();
  await page.keyboard.press(key);
  await until(async () => (await engineState()).layers[id] === on, `${id} did not go ${on ? "on" : "off"}`);
}

async function press(layerName, on) {
  const pressed = async () => (await attr(SWITCH(layerName), "aria-pressed")) === "true";
  if ((await pressed()) !== on) await page.click(SWITCH(layerName));
  await until(async () => (await pressed()) === on, `${layerName} did not go ${on ? "on" : "off"}`);
  await pointerAway();
}

/** Wind on, and its lines moving (or its arrows drawn). */
async function windOn(mode = "particles") {
  await press("wind", true);
  await until(async () => {
    const now = await wind();
    return now?.mode === mode && (mode === "arrows" ? now.arrows > 0 : now.lines > 100 && now.steps > 10);
  }, async () => `the wind is not drawn: ${JSON.stringify({ ...(await wind()), sample: undefined })}`);
}

async function allOff() {
  for (const name of ["temperature", "rain", "wind"]) await press(name, false);
  await until(async () => (await drawn()) === null && (await wind()) === null, "a weather map is still drawn");
}

async function chooseLook(id) {
  await page.click(`#toolbar-right button[data-style="${id}"]`);
  await until(async () => (await look())?.style === id, async () => `the map draws ${JSON.stringify(await look())}`);
  await pointerAway();
  await mapSettled(page);
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

/** What lies over the colours: every place name and border must come after the weather layer. */
const layerOrder = () => page.evaluate(() => {
  const { map } = window.__maats;
  const order = map.getLayersOrder();
  const at = order.indexOf("wxmap");
  const kinds = order.map((id) => ({ id, type: map.getLayer(id).type }));
  return {
    at,
    namesBelow: kinds.slice(0, Math.max(0, at)).filter((one) => one.type === "symbol").map((one) => one.id),
    bordersBelow: kinds.slice(0, Math.max(0, at)).filter((one) => /^boundaries/.test(one.id)).map((one) => one.id),
    namesAbove: kinds.slice(at + 1).filter((one) => one.type === "symbol").length,
  };
});

/** The particles' heads that are not on the side of the ball facing the viewer (on the flat map: none). */
const farHeads = () => page.evaluate(() => {
  const probe = window.__maats.wind();
  return probe.sample.filter(([lon, lat]) => !window.__maats.nearSide(lon, lat)).length;
});

/** Where the map itself draws the sampled heads: how many in the left and right halves of its canvas. */
const halves = () => page.evaluate(() => {
  const { map } = window.__maats;
  const width = map.getCanvas().clientWidth;
  const xs = window.__maats.wind().sample.map(([lon, lat]) => map.project([lon, lat]).x);
  return { left: xs.filter((x) => x >= 0 && x < width / 2).length, right: xs.filter((x) => x >= width / 2 && x <= width).length };
});

/** Heads on both sides of the 180 degree line (running longitudes or not). */
const bothSidesOfTheDateLine = (heads) => heads.some(([lon]) => ((lon % 360) + 360) % 360 > 180)
  && heads.some(([lon]) => ((lon % 360) + 360) % 360 < 180);

/** The deck.gl layers the fleet's overlay draws now, lowest first. */
const deckLayers = () => page.evaluate(() => window.__maats.fleet.overlay._deck.props.layers.map((one) => one.id));

/** As a map that follows a ship or plane: the camera moved a little with jumpTo every frame, for `ms`. */
const follow = (ms) => page.evaluate((ms) => new Promise((done) => {
  const { map } = window.__maats;
  const started = performance.now();
  let moving = false;
  const frame = () => {
    const centre = map.getCenter();
    map.jumpTo({ center: [centre.lng + 0.004, centre.lat + 0.002] });
    moving ||= map.isMoving();
    if (performance.now() - started < ms) requestAnimationFrame(frame);
    else done({ moving });
  };
  requestAnimationFrame(frame);
}), ms);

const pan = () => page.evaluate(() => {
  const { map } = window.__maats;
  map.panBy([300, 120], { duration: 1800 });
  setTimeout(() => map.panBy([-300, -120], { duration: 1800 }), 1850);
});

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-windradar-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  const made = spawnSync(PYTHON, [join(ROOT, "tests", "helpers", "tinypacks.py"), join(home, "packs"),
    "satellite-z10:satellite:10", "terrain-z7:terrain:7"], { encoding: "utf8" });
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

test("a: a third switch, Wind (key B), under 'Weather maps'; off; the right toolbar still fits at 1366 x 768 and 1000 x 560", async () => {
  assert.equal(await text(`${SWITCH("wind")} .tool-label`), "Wind");
  assert.equal(await attr(SWITCH("wind"), "aria-pressed"), "false");
  assert.equal(await attr(SWITCH("wind"), "data-keys"), "B");
  assert.equal(await attr(SWITCH("wind"), "aria-keyshortcuts"), "B");
  assert.match(await attr(SWITCH("wind"), "data-tip"), /^Wind forecast \(NOAA GFS\): moving lines/);
  assert.match(await attr(SWITCH("rain"), "data-tip"), /or the rain radar \(RainViewer\)/);
  assert.equal(await wind(), null);
  const state = await engineState();
  assert.equal(state.layers.wind, false);
  assert.equal(state.layers.radar, false);
  assert.equal(state.sources.find((source) => source.id === "fake-rainviewer").state, "off");
  try {
    for (const size of [{ width: 1000, height: 560 }, VIEWPORT]) {
      await page.setViewportSize(size);
      await sleep(300);
      const fits = await page.evaluate(() => {
        const bar = document.getElementById("toolbar-right");
        const gear = document.getElementById("settings-open").getBoundingClientRect();
        return { fits: bar.scrollHeight <= bar.clientHeight, gear: gear.bottom <= bar.getBoundingClientRect().bottom + 0.5 };
      });
      assert.ok(fits.fits && fits.gear, `the right toolbar does not fit at ${size.width} x ${size.height}`);
      await shot(page, FOLDER, `a-toolbar-${size.width}x${size.height}`, page.locator("#toolbar-right"));
    }
  } finally {
    await page.setViewportSize(VIEWPORT);
  }
  await mapSettled(page);
});

test("b: Wind over the made-up fleet: moving lines under the ships and planes, its card and legend", async () => {
  await layer("s", true);
  await layer("p", true);
  await goTo(page, 10, 40, 3.5);
  const plain = await shot(page, FOLDER, "b-without", page.locator("#map"));
  await page.keyboard.press("b");
  await windOn();
  const probe = await wind();
  assert.equal(probe.mode, "particles");
  assert.equal(probe.reason, null);
  assert.match(probe.field, /^\/api\/wx\/field\/wind\/\d{10}\/\d+$/);
  assert.ok(probe.particles >= 800 && probe.particles <= 5000, String(probe.particles));
  assert.equal(probe.outside, 0);
  assert.ok(probe.stepMs < 6, `a step takes ${probe.stepMs} ms`);
  // It moves: about 30 steps a second.
  const before = probe.steps;
  await sleep(1000);
  const later = await wind();
  assert.ok(later.steps - before >= 20 && later.steps - before <= 40, `${later.steps - before} steps in a second`);
  // The lines lie under everything else of the fleet's overlay.
  // (deck.gl's own list of what the overlay draws, lowest first.)
  const order = await page.evaluate(() => window.__maats.fleet.overlay._deck.props.layers.map((one) => one.id));
  const lowest = order.findIndex((id) => /^(ships|planes)/.test(id));
  assert.ok(lowest > 0 && order.indexOf("wind-lines") >= 0 && order.indexOf("wind-lines") < lowest, order.join(" "));
  const lines = await shot(page, FOLDER, "b-wind-ops", page.locator("#map"));
  const facts = await pictureFacts(page, lines, plain);
  assert.ok(facts.changed > 0.01, `the lines changed only ${(facts.changed * 100).toFixed(2)}% of the map`);
  // The card: the wind alone.
  assert.ok(await page.isVisible("#wxcard"));
  assert.equal(await text("#wxcard-title"), "Wind forecast");
  assert.equal(await text("#wxcard-wind-title"), "Wind 10 m above the ground");
  assert.equal(await text("#wxcard-wind-unit"), "km/h");
  assert.equal(await text("#wxcard-wind-ticks"), "020406080");
  assert.ok(await page.isHidden("#wxcard-legend"));
  assert.ok(await page.isHidden("#wxcard-opacity"));
  assert.ok(await page.isHidden("#wxcard-rainview"));
  assert.ok(await page.isVisible("#wxcard-time"));
  assert.match(await text("#wxcard-when"), /^\w{3} \d\d:\d\d, now$/);
  assert.match(await text("#wxcard-run"), /^GFS run (00|06|12|18) UTC/);
  // The wind's own age, not "Loading" for ever (its step has numbers, not tiles).
  assert.doesNotMatch(await text("#wxcard-age"), /Loading/);
  assert.equal(await text("#wxcard-credit"), TEST_WORDS);
  assert.equal(await attr(SWITCH("wind"), "aria-pressed"), "true");
  assert.ok(await page.isHidden("#start-hint"));
  await shot(page, FOLDER, "b-card-wind", page.locator("#wxcard"));
  // A light look (Terrain): dark lines.
  await chooseLook("terrain");
  await sleep(500);
  await shot(page, FOLDER, "b-wind-terrain", page.locator("#map"));
  await chooseLook("ops");
});

test("c: the wind's legend follows Settings' units; the time slider brings another step's wind", async () => {
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { units: "nautical" }));
  await until(async () => (await text("#wxcard-wind-unit")) === "kn", "the legend did not turn to knots");
  assert.equal(await text("#wxcard-wind-ticks"), "010203040");
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { units: "imperial" }));
  await until(async () => (await text("#wxcard-wind-unit")) === "mph", "the legend did not turn to mph");
  assert.equal(await text("#wxcard-wind-ticks"), "01020304050");
  await page.evaluate(() => window.__maats.bus.emit("settings:set", { units: "metric" }));
  await until(async () => (await text("#wxcard-wind-unit")) === "km/h", "the legend did not turn back");
  const first = (await wind()).field;
  await page.focus("#wxcard-time");
  for (let k = 0; k < 4; k++) await page.keyboard.press("ArrowRight");
  await until(async () => (await wind()).field !== first && (await wind()).field !== null,
    "the +12 h wind was not fetched");
  assert.match(await text("#wxcard-when"), /, in 1[123] h$/);
  await page.keyboard.press("Home");
  await until(async () => (await wind()).field === first, "the wind did not go back to now");
  // A step that will not come (not published yet, as the engine says it): no wind of another time meanwhile.
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const held = bus.latest("wxmaps");
    window.__heldWx = held;
    bus.emit("wxmaps", { ...held, ahead: 48, layers: { ...held.layers, wind: { ...held.layers.wind,
      field: null, hour: null, valid: null, problem: "missing", again: Math.floor(Date.now() / 1000) + 300 } } });
  });
  await until(async () => (await wind()).field === null, "the wind of another time stayed on the map");
  const missing = await wind();
  assert.equal(missing.valid, null);
  assert.equal(missing.lines, 0);
  await sleep(300);
  assert.ok(!(await deckLayers()).includes("wind-lines"), "the lines are drawn for a step that will not come");
  // Back to a step that is there: its wind again.
  await page.evaluate(() => window.__maats.bus.emit("wxmaps", window.__heldWx));
  await until(async () => (await wind()).field === first && (await wind()).lines > 100, "the wind did not come back");
  await pointerAway();
});

test("d: Wind over Temperature, and over Rain: the colours under the names, the lines over them, both legends", async () => {
  await press("temperature", true);
  await until(async () => ((now) => now?.layer === "temperature" && now.loaded)(await drawn()), "no temperature map");
  await mapSettled(page);
  assert.equal((await wind()).mode, "particles");
  assert.equal(await text("#wxcard-title"), "Temperature forecast");
  assert.ok(await page.isVisible("#wxcard-legend"));
  assert.ok(await page.isVisible("#wxcard-wind"));
  assert.equal(await text("#wxcard-unit"), "°C");
  await shot(page, FOLDER, "d-wind-over-temperature", page.locator("#map"));
  await shot(page, FOLDER, "d-card-both", page.locator("#wxcard"));
  await press("rain", true);
  // Drawn and loaded: a tile still on its way when the forecast is switched off would be answered 404.
  await until(async () => ((now) => now?.layer === "rain" && now.loaded)(await drawn()), "no rain map");
  assert.equal((await engineState()).layers.temperature, false);
  assert.equal((await engineState()).layers.wind, true);
  assert.equal(await text("#wxcard-title"), "Rain and snow forecast");
  await mapSettled(page);
  await shot(page, FOLDER, "d-wind-over-rain", page.locator("#map"));
  await press("rain", false);
  assert.equal((await wind()).mode, "particles");
});

test("e: while the map is dragged or zoomed the lines go on moving and are drawn; at rest all are in the view", async () => {
  await goTo(page, 10, 40, 3.5);
  const resting = await wind();
  assert.equal(resting.moving, false);
  await pan();
  await sleep(400);
  const moving = await wind();
  assert.equal(moving.moving, true);
  assert.ok(moving.lines > 100, `only ${moving.lines} lines while the map moves`);
  const drawnWhileMoving = await page.evaluate(() => window.__maats.fleet.overlay._deck.props.layers.map((one) => one.id));
  assert.ok(drawnWhileMoving.includes("wind-lines"), "the lines are not drawn while the map moves");
  // They go on moving: steps are made during the pan.
  const steps = (await wind()).steps;
  await sleep(500);
  assert.ok((await wind()).moving, "the pan ended too soon for the test");
  assert.ok((await wind()).steps > steps + 5, "the lines stood still while the map moved");
  await mapSettled(page);
  await until(async () => !(await wind()).moving && (await wind()).lines > 100, "the lines were lost after the pan");
  await until(async () => (await wind()).outside === 0, "lines outside the view after the pan", 3000);
  // A zoom out: they are spread afresh over the wider view, drawn all the while (looked at on every frame of it).
  const zooming = await page.evaluate(() => new Promise((done) => {
    const { map } = window.__maats;
    let frames = 0, least = Infinity;
    const frame = () => {
      const now = window.__maats.wind();
      if (map.isMoving() && now.moving) {
        frames++;
        least = Math.min(least, now.lines);
      }
      if (map.isMoving() || frames === 0) requestAnimationFrame(frame);
      else done({ frames, least });
    };
    map.zoomTo(1.8, { duration: 1500 });
    requestAnimationFrame(frame);
  }));
  assert.ok(zooming.frames > 10, `only ${zooming.frames} frames seen while zooming`);
  assert.ok(zooming.least > 100, `only ${zooming.least} lines at one moment while zooming`);
  await mapSettled(page);
  const spread = await wind();
  assert.equal(spread.moving, false);
  await until(async () => (await wind()).outside === 0, "lines outside the view after the zoom", 3000);
  const lons = (await wind()).sample.map(([lon]) => lon);
  assert.ok(Math.max(...lons) - Math.min(...lons) > 60, `the lines stayed bunched after the zoom out: ${Math.min(...lons)} to ${Math.max(...lons)}`);
});

test("f: with reduced motion the wind is still arrows on a thinned grid; back to lines without it", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await until(async () => ((now) => now?.mode === "arrows" && now.arrows > 0)(await wind()), "no arrows with reduced motion");
  const probe = await wind();
  assert.equal(probe.reason, "reduced-motion");
  assert.ok(probe.arrows >= 50 && probe.arrows <= 1500, String(probe.arrows));
  // Nothing moves: no step is made.
  const steps = probe.steps;
  await sleep(600);
  assert.equal((await wind()).steps, steps);
  // A map that follows a ship or plane moves a little every frame (jumpTo: the map never says it is moving):
  // the arrows lie on the ground and are not worked out again for each frame.
  const builds = (await wind()).arrowBuilds;
  const followed = await follow(1500);
  assert.equal(followed.moving, false);
  const after = await wind();
  assert.equal(after.moving, false);
  assert.ok(after.arrowBuilds - builds <= 1, `the arrows were worked out ${after.arrowBuilds - builds} times in 1.5 s`);
  assert.ok(after.arrows >= 50, String(after.arrows));
  await goTo(page, 10, 40, 3.5);
  await shot(page, FOLDER, "f-arrows-ops", page.locator("#map"));
  await chooseLook("terrain");
  await shot(page, FOLDER, "f-arrows-terrain", page.locator("#map"));
  await chooseLook("ops");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await until(async () => (await wind())?.mode === "particles", "the lines did not come back");
});

test("g: on the ball the lines move on the near side only, across the 180 degree line too; arrows too", async () => {
  await globe(true);
  await goTo(page, 10, 30, 1.6);
  await until(async () => (await wind()).lines > 100 && !(await wind()).moving, "no lines on the ball");
  for (let k = 0; k < 5; k++) {
    assert.equal(await farHeads(), 0, "a particle behind the ball");
    assert.equal((await wind()).outside, 0);
    await sleep(200);
  }
  assert.equal(await page.evaluate(() => window.__maats.globe().viewport), "GlobeViewport");
  await shot(page, FOLDER, "g-ball-whole", page.locator("#map"));
  // The date line: lines on both sides of it, none jumping across the world.
  await goTo(page, 180, 20, 3);
  await until(async () => (await wind()).lines > 100 && !(await wind()).moving, "no lines at the date line");
  await sleep(800);
  const heads = (await wind()).sample;
  assert.ok(bothSidesOfTheDateLine(heads), "the lines are on one side of the date line only");
  assert.equal(await farHeads(), 0);
  await shot(page, FOLDER, "g-ball-date-line", page.locator("#map"));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await goTo(page, 10, 30, 1.6);
  await until(async () => ((now) => now?.mode === "arrows" && now.arrows > 0)(await wind()), "no arrows on the ball");
  await shot(page, FOLDER, "g-ball-arrows", page.locator("#map"));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await globe(false);
  // The flat map across the date line.
  await goTo(page, 180, 20, 3);
  await until(async () => (await wind()).lines > 100 && !(await wind()).moving, "no lines at the date line, flat");
  await sleep(800);
  assert.equal((await wind()).outside, 0);
  // Over the whole screen, on both sides of the line (not one half of it left empty).
  assert.ok(bothSidesOfTheDateLine((await wind()).sample), "the flat map's lines are on one side of the date line only");
  const spread = await halves();
  assert.ok(spread.left > 50 && spread.right > 50, `the heads on screen: ${JSON.stringify(spread)}`);
  await shot(page, FOLDER, "g-flat-date-line", page.locator("#map"));
});

test("h: the frame times with Wind on over the made-up fleet: at most 20 ms, and at most 2 ms more than without", async () => {
  await until(async () => ((await counts())?.ships ?? 0) > 2500 && ((await counts())?.planes ?? 0) > 1000,
    async () => `the made-up fleet is not all there: ${JSON.stringify(await counts())}`, 30000);
  // Each measured twice, the better kept: this PC's other work can take a frame now and then.
  const measureOnce = async (moving) => {
    await goTo(page, 10, 40, 3.5);
    await mapSettled(page);
    await sleep(500);
    if (moving) await pan();
    return frameTimes(page, 3.4);
  };
  const measure = async (moving) => {
    const first = await measureOnce(moving);
    const second = await measureOnce(moving);
    return first.median <= second.median ? first : second;
  };
  await press("wind", false);
  await until(async () => (await wind()) === null, "the wind stayed");
  const stillWithout = await measure(false);
  const panWithout = await measure(true);
  await windOn();
  const stillWith = await measure(false);
  assert.equal((await wind()).mode, "particles", "the lines gave way to arrows: the frames were too slow");
  const panWith = await measure(true);
  await mapSettled(page);
  const c = await counts();
  const probe = await wind();
  const canvas = await page.evaluate(() => {
    const drawn = window.__maats.map.getCanvas();
    return `${drawn.clientWidth} x ${drawn.clientHeight}`;
  });
  const said = (one) => `median ${one.median.toFixed(1)} ms, 99th ${one.p99.toFixed(1)} ms`;
  console.log(`frames with ${c.ships} ships and ${c.planes} planes: at rest without wind ${said(stillWithout)}, with wind `
    + `${said(stillWith)} (${probe.particles} particles over ${canvas} pixels, ${probe.stepMs.toFixed(2)} ms a step); panning without `
    + `${said(panWithout)}, with ${said(panWith)}`);
  for (const [name, withWind, without] of [["at rest", stillWith, stillWithout], ["panning", panWith, panWithout]]) {
    assert.ok(withWind.median <= 20, `${name}: median frame ${withWind.median.toFixed(1)} ms`);
    assert.ok(withWind.median <= without.median + 2,
      `${name}: the wind costs frames: ${withWind.median.toFixed(1)} ms against ${without.median.toFixed(1)} ms`);
  }
});

test("i: Rain's radar: the card chooses it; RainViewer's pictures (made up) under the names, zoom 7 at most, with its time", async () => {
  await press("wind", false);
  await goTo(page, 10, 45, 4);
  await press("rain", true);
  // Drawn and loaded: a tile still on its way when the forecast is switched off would be answered 404.
  await until(async () => ((now) => now?.layer === "rain" && now.loaded)(await drawn()), "no rain map");
  assert.ok(await page.isVisible("#wxcard-rainview"));
  assert.equal(await attr('#wxcard-rainview [data-view="forecast"]', "aria-checked"), "true");
  await page.click('#wxcard-rainview [data-view="radar"]');
  await until(async () => ((now) => now?.layer === "radar" && now.loaded)(await drawn()),
    async () => `the radar is not drawn: ${JSON.stringify(await drawn())}`);
  await mapSettled(page);
  const state = await engineState();
  assert.equal(state.layers.rain, false);
  assert.equal(state.layers.radar, true);
  assert.equal(await attr(SWITCH("rain"), "aria-pressed"), "true");
  assert.equal(await attr('#wxcard-rainview [data-view="radar"]', "aria-checked"), "true");
  const probe = await drawn();
  assert.match(probe.tiles, new RegExp(`^http://127\\.0\\.0\\.1:${port}/wx/radar/\\d{10}/\\{z\\}/\\{x\\}/\\{y\\}\\.png$`));
  assert.equal(probe.maxzoom, 7);
  const order = await layerOrder();
  assert.ok(order.at > 0);
  assert.deepEqual(order.namesBelow, []);
  assert.deepEqual(order.bordersBelow, []);
  assert.ok(order.namesAbove > 0);
  // The card: its title, its frame's time in the user's own time, no time slider, the opacity, the credit.
  assert.equal(await text("#wxcard-title"), "Rain and snow radar");
  const frame = (await wx()).radar.frame;
  const clock = await page.evaluate((seconds) => new Intl.DateTimeFormat("en-GB",
    { hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(seconds * 1000)), frame);
  assert.equal(await text("#wxcard-radar"), `Radar, ${clock}`);
  assert.ok(await page.isHidden("#wxcard-time"));
  assert.ok(await page.isHidden("#wxcard-legend"));
  assert.ok(await page.isVisible("#wxcard-opacity"));
  assert.equal(await text("#wxcard-credit"), TEST_WORDS);
  await until(async () => (await attr('#sources li[data-source="fake-rainviewer"]', "data-state")) === "live",
    "the radar's light is not lit");
  // Close in (zoom 9): the map enlarges zoom-7 pictures and never asks for more.
  const asked = [];
  page.on("request", (request) => { if (/\/wx\/radar\//.test(request.url())) asked.push(request.url()); });
  await goTo(page, 10, 45, 9);
  assert.ok(asked.length > 0 && asked.every((url) => /\/wx\/radar\/\d{10}\/[0-7]\/\d+\/\d+\.png$/.test(url)), asked.join(" "));
  await goTo(page, 10, 45, 4);
  await shot(page, FOLDER, "i-radar-ops", page.locator("#map"));
  await shot(page, FOLDER, "i-card-radar", page.locator("#wxcard"));
  // The real credit (made up here, as the engine sends it with --source live): on the card, a link to RainViewer.
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const held = bus.latest("wxmaps");
    bus.emit("wxmaps", { ...held, radar: { ...held.radar, credit: "Weather data by RainViewer", link: "https://www.rainviewer.com/" } });
  });
  assert.equal(await text("#wxcard-credit"), "Weather data by RainViewer");
  assert.equal(await attr("#wxcard-credit a", "href"), "https://www.rainviewer.com/");
  await page.click("#credits-button");
  await until(async () => (await attr("#credits-panel", "data-open")) === "true", "the credits panel did not open");
  assert.equal(await text('#credits-list section[data-group="weather"] li[data-source="fake-rainviewer"]'), TEST_WORDS);
  await page.click("#credits-close");
});

test("j: the radar stays under the names over a change of look and on the ball; with no frames, 'No radar now'", async () => {
  for (const id of ["satellite", "terrain", "ops"]) {
    await chooseLook(id);
    await until(async () => ((now) => now?.layer === "radar" && now.loaded)(await drawn()), `the radar is gone on ${id}`);
    const order = await layerOrder();
    assert.deepEqual(order.namesBelow, [], `names under the radar on ${id}`);
    assert.ok(order.namesAbove > 0, `no names over the radar on ${id}`);
  }
  await globe(true);
  await goTo(page, 10, 45, 3);
  await until(async () => ((now) => now?.layer === "radar" && now.loaded)(await drawn()), "the radar is gone on the ball");
  assert.doesNotMatch((await drawn()).tiles, /\?globe=1/);
  assert.deepEqual((await layerOrder()).namesBelow, []);
  await shot(page, FOLDER, "j-radar-ball", page.locator("#map"));
  await globe(false);
  // RainViewer's index with no frames (what net.ts would put on the bus).
  await page.evaluate(() => {
    const { bus } = window.__maats;
    const held = bus.latest("wxmaps");
    bus.emit("wxmaps", { ...held, radar: { ...held.radar, frame: null, tiles: null, frames: 0 } });
  });
  await until(async () => (await text("#wxcard-radar")) === "No radar now", async () => `the card says ${await text("#wxcard-radar")}`);
  await until(async () => (await drawn()) === null, "a radar picture stayed");
  await shot(page, FOLDER, "j-card-no-radar", page.locator("#wxcard"));
  // Back to the forecast, and Rain pressed again brings back the view chosen last.
  await page.click('#wxcard-rainview [data-view="forecast"]');
  await until(async () => ((now) => now?.layer === "rain" && now.loaded)(await drawn()), "the forecast did not come back");
  await press("rain", false);
  await page.keyboard.press("u");
  await until(async () => ((now) => now?.layer === "rain" && now.loaded)(await drawn()), "U did not bring back the forecast");
  await page.click('#wxcard-rainview [data-view="radar"]');
  await until(async () => (await drawn())?.layer === "radar", "the radar did not come back");
  await press("rain", false);
  await until(async () => (await drawn()) === null && (await page.isHidden("#wxcard")), "the radar stayed");
  assert.equal((await engineState()).layers.radar, false);
  await page.keyboard.press("u");
  await until(async () => (await drawn())?.layer === "radar", "U did not bring back the radar chosen last");
  await allOff();
});

test("k: no page-policy violation, nothing left this PC, and the page reported no error", async () => {
  await mapSettled(page);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(errors.filter((error) => /Content Security Policy|Refused to/i.test(error)), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors.filter((error) => !/^404 for .*\/api\/photo/.test(error)), []);
});
