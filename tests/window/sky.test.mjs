// The globe's sky and Spin in the window (docs/ARCHITECTURE.md, "Sky and
// spin"): the real page in headless Edge against the real engine with
// --source fake, in a scratch data folder of its own (a COPY of the test
// pack's fonts, symbols and small street map). Nothing is written to
// tests/data, and the folder is deleted at the end.
//
// The sky's time is the test's: window.__maats.sky.clock(ms) stands in for
// the real clock (a made-up moment, 8 December 2026 at 00:00 UTC), so where
// the stars, the Moon and the Sun are is known. Staged inside the test, each marked
// where it is used: POST /api/open is answered (204) so that no browser tab
// opens; the engine's "window minimised" is sent on the page's bus as net.ts
// would; less motion is asked for with Playwright's emulateMedia; the page
// hidden is a stand-in document.hidden with its "visibilitychange"; and the
// views the page sends the engine are noted (window.__views) on their way
// out, unchanged.
//
//   cd window && npm run test:window
//
// Screenshots go to tests/artifacts/sky/.

import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import {
  findLoneObject, freePort, frameTimes, goTo, launchBrowser, mapSettled, openPage, shot, sleep, startTestEngine,
  stopEngine, TEST_HOME, whereOnScreen,
} from "./harness.mjs";

const FOLDER = "sky";
const VIEWPORT = { width: 1366, height: 768 };
/**
 * A made-up moment: 8 December 2026, 00:00 UTC. The Moon is then overhead near 25.9 S, 164.8 E (JPL Horizons), the
 * Sun near 22.69 S, 177.92 E (NOAA's solar calculator).
 */
const MOMENT = Date.parse("2026-12-08T00:00:00Z");
/** Spin waits this long after the user leaves the map alone (spinlogic.ts REST_MS), and a little more. */
const REST_MS = 5000;
const SWITCH = "#settings-spin";

let port, home, engine, browser, page, external, errors, items;

async function prepare(p) {
  // Staged: the engine would open a tab in the PC's browser.
  await p.route((url) => url.pathname === "/api/open", (route) => route.fulfill({ status: 204 }));
  await p.addInitScript(() => {
    window.__policy = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__policy.push(`${event.violatedDirective} ${event.blockedURI}`);
    });
    // Staged: every view the page tells the engine is noted on its way out (and sent as it was).
    window.__views = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      try {
        const message = JSON.parse(data);
        if (message.t === "view") window.__views.push({ at: performance.now(), center: message.center });
      } catch { /* not JSON: not a view */ }
      return send.call(this, data);
    };
  });
}

// ---------------------------------------------------------------- helpers

const text = async (selector) => ((await page.textContent(selector)) ?? "").replace(/\s+/g, " ").trim();
const attr = (selector, name) => page.getAttribute(selector, name);
const spin = () => page.evaluate(() => window.__maats.spin());
const sky = () => page.evaluate(() => window.__maats.sky.probe());
const engineState = () => page.evaluate(async () => (await (await fetch("/api/state")).json()));
const centre = () => page.evaluate(() => {
  const { map } = window.__maats;
  return { lon: map.getCenter().lng, lat: map.getCenter().lat, zoom: map.getZoom() };
});
/** The pointer off the map (on the left toolbar's empty foot): it touches nothing of the map. */
const pointerAway = () => page.mouse.move(30, 690);
/** Degrees from one longitude to the next, the short way (west is negative). */
const lonStep = (from, to) => ((((to - from) % 360) + 540) % 360) - 180;

async function until(happened, complaint, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await happened())) {
    assert.ok(Date.now() < deadline, typeof complaint === "function" ? await complaint() : complaint);
    await sleep(50);
  }
}

async function globe(on) {
  if ((await attr("#globe-toggle", "aria-pressed")) !== String(on)) await page.click("#globe-toggle");
  await until(async () => (await page.evaluate(() => window.__maats.globe().projection)) === (on ? "globe" : "mercator"),
    "the projection did not change");
  await pointerAway();
  await mapSettled(page);
}

async function openDisplay() {
  if (!(await page.isVisible("#settings-panel"))) await page.click("#settings-open");
  await page.click("#settings-tab-display");
}

async function closeSettings() {
  if (await page.isVisible("#settings-panel")) await page.click("#settings-close");
  await until(async () => !(await page.isVisible("#settings-panel")), "Settings did not close");
}

/** Spin on or off with its switch in Settings, Display, saved in the engine. */
async function spinSwitch(on) {
  await openDisplay();
  if ((await attr(SWITCH, "aria-checked")) !== String(on)) await page.click(SWITCH);
  await until(async () => (await engineState()).settings.globe_spin === on, `Spin was not saved ${on ? "on" : "off"}`);
  assert.equal(await attr(SWITCH, "aria-checked"), String(on));
  await closeSettings();
  await pointerAway();
}

async function state(wanted, complaint, ms = 20000) {
  await until(async () => (await spin()).state === wanted, async () => `${complaint}: ${JSON.stringify(await spin())}`, ms);
}

/** How far the middle of the map moves over a time, in degrees of longitude (west negative), and its latitude and zoom. */
async function drift(ms) {
  const first = await centre();
  await sleep(ms);
  const last = await centre();
  return { lon: lonStep(first.lon, last.lon), lat: last.lat - first.lat, zoom: last.zoom - first.zoom };
}

/** The map's pixels as a picture (RGBA rows), worked out in the page from a screenshot of #map. */
async function mapPixels() {
  const png = await page.locator("#map").screenshot();
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d");
    context.drawImage(image, 0, 0);
    return { width: image.width, height: image.height, data: [...context.getImageData(0, 0, image.width, image.height).data] };
  }, png.toString("base64"));
}

const brightness = (data, at) => (data[at] + data[at + 1] + data[at + 2]) / 3;

/**
 * Where a star stands on the screen, worked out here on its own (not the page's sums): its J2000 place
 * brought to the date with Meeus's low-precision precession, sidereal time by the IAU 1982 formula, and a
 * pinhole camera looking at the earth's centre through the middle of the map, as MapLibre's globe does.
 */
function starOnScreen(raJ2000, decJ2000, ms, view) {
  const rad = Math.PI / 180;
  const days = (ms - Date.UTC(2000, 0, 1, 12)) / 86400000;
  const years = days / 365.25;
  const ra = raJ2000 + (3.075 + 1.336 * Math.sin(raJ2000 * rad) * Math.tan(decJ2000 * rad)) * years * 15 / 3600;
  const dec = decJ2000 + 20.04 * Math.cos(raJ2000 * rad) * years / 3600;
  const sidereal = (280.46061837 + 360.98564736629 * days) % 360;
  // The star's direction in the earth's frame: over longitude ra - sidereal.
  const lon = (ra - sidereal) * rad, lat = dec * rad;
  const s = [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
  const lc = view.lon * rad, pc = view.lat * rad;
  const c = [Math.cos(pc) * Math.cos(lc), Math.cos(pc) * Math.sin(lc), Math.sin(pc)];
  const east = [-Math.sin(lc), Math.cos(lc), 0];
  const north = [-Math.sin(pc) * Math.cos(lc), -Math.sin(pc) * Math.sin(lc), Math.cos(pc)];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const focal = view.height / 2 / Math.tan(view.fov / 2 * rad);
  const depth = -dot(s, c);
  return { x: view.width / 2 + focal * dot(s, east) / depth, y: view.height / 2 - focal * dot(s, north) / depth };
}

// ---------------------------------------------------------------- the tests

before(async () => {
  assert.ok(existsSync(join(TEST_HOME, "packs", "world-z5.pmtiles")),
    "the test map pack is missing: run tools/get_pack.py --home tests/data --maxzoom 5");
  home = mkdtempSync(join(tmpdir(), "maats-sky-"));
  mkdirSync(join(home, "packs"));
  cpSync(join(TEST_HOME, "packs", "assets"), join(home, "packs", "assets"), { recursive: true });
  copyFileSync(join(TEST_HOME, "packs", "world-z5.pmtiles"), join(home, "packs", "world-z5.pmtiles"));
  port = await freePort();
  engine = await startTestEngine(port, home);
  browser = await launchBrowser();
  ({ page, external, errors, items } = await openPage(browser, port, VIEWPORT, prepare));
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  await pointerAway();
});

after(async () => {
  await browser?.close();
  if (engine) await stopEngine(engine);
  if (home) rmSync(home, { recursive: true, force: true });
});

test("a: Spin is off at first, in Settings, Display, under its own heading, and nothing listens or moves", async () => {
  assert.equal((await engineState()).settings.globe_spin, false);
  const off = await spin();
  assert.equal(off.state, "off");
  assert.equal(off.listening, false);
  assert.equal(off.steps, 0);
  await openDisplay();
  assert.equal(await text("#settings-globe-label"), "Globe");
  assert.equal(await text("#settings-spin-label"), "Spin the globe slowly");
  assert.equal(await attr(SWITCH, "role"), "switch");
  assert.equal(await attr(SWITCH, "aria-checked"), "false");
  assert.equal(await text(`${SWITCH} .switch-word`), "Off");
  assert.match(await text("#settings-spin-words"), /^On the globe: about one turn in four minutes, eastward as the earth turns\./);
  assert.equal(await text("#settings-spin-said"), "");
  await shot(page, FOLDER, "a-settings-display", page.locator("#settings-panel"));
  await closeSettings();
  // On the globe, switched off: the map stays where it is.
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  const still = await drift(1500);
  assert.equal(still.lon, 0);
  assert.equal((await spin()).steps, 0);
});

test("b: switched on, the globe turns slowly eastward (the middle drifts west, about 1.5 degrees a second at world zoom); remembered", async () => {
  await spinSwitch(true);
  await state("turning", "it did not start turning");
  const moved = await drift(2000);
  // 1.5 degrees a second: about 3 degrees in 2 seconds (headless frames are not exact).
  assert.ok(moved.lon < -1.5 && moved.lon > -4.5, `the middle moved ${moved.lon} degrees in 2 seconds`);
  assert.ok(Math.abs(moved.lat) < 1e-6 && Math.abs(moved.zoom) < 1e-9, `it moved more than sideways: ${JSON.stringify(moved)}`);
  assert.equal((await spin()).listening, true);
  // The frames while it turns (recorded; the PC draws them easily).
  const frames = await frameTimes(page, 3);
  console.log(`frames while it turns at 1366 x 768, zoom 1.6: ${JSON.stringify(frames)}`);
  assert.ok(frames.median < 34, `the median frame took ${frames.median} ms`);
  await shot(page, FOLDER, "b-turning");
  // Remembered: the page opened again turns by itself.
  await page.reload();
  await page.evaluate(() => window.__maats.ready);
  await page.evaluate((ms) => window.__maats.sky.clock(ms), MOMENT);
  await pointerAway();
  await state("turning", "Spin was not remembered");
  await openDisplay();
  assert.equal(await attr(SWITCH, "aria-checked"), "true");
  await closeSettings();
  await globe(true);
});

test("c: a drag, the wheel, a key on the map or a flight stops it at once; it goes on only after a few seconds of rest", async () => {
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
  await state("turning", "it was not turning");
  const box = await page.locator("#map").boundingBox();
  const midX = box.x + box.width / 2, midY = box.y + box.height / 2;

  // A drag: stopped at the first touch, the map stays where the user left it.
  await page.mouse.move(midX, midY);
  await page.mouse.down();
  assert.notEqual((await spin()).state, "turning");
  await page.mouse.move(midX - 120, midY, { steps: 8 });
  await page.mouse.up();
  await mapSettled(page);
  assert.equal((await spin()).state, "resting");
  const resting = await drift(2000);
  assert.equal(resting.lon, 0, "it turned during the rest after a drag");
  // Left alone, it goes on.
  await state("turning", "it did not go on after the rest", REST_MS + 4000);

  // The wheel.
  await page.mouse.move(midX, midY);
  await page.mouse.wheel(0, -200);
  assert.equal((await spin()).state, "resting");
  await mapSettled(page);
  assert.equal((await drift(1500)).lon, 0, "it turned while the user zoomed");

  // A key on the map (its arrows slide it).
  await state("turning", "it did not go on after the wheel", REST_MS + 4000);
  await page.focus(".maplibregl-canvas");
  await page.keyboard.press("ArrowRight");
  assert.equal((await spin()).state, "resting");
  await mapSettled(page);

  // A flight, as the panels make one (News "Show on map", a hazard, a search): the flight wins.
  await state("turning", "it did not go on after the key", REST_MS + 4000);
  await page.evaluate(() => window.__maats.map.flyTo({ center: [100, 10], zoom: 1.8, duration: 1500 }));
  await until(async () => (await spin()).state === "resting", "a flight did not stop it", 2000);
  await mapSettled(page);
  const landed = await centre();
  assert.ok(Math.abs(landed.lon - 100) < 0.5 && Math.abs(landed.zoom - 1.8) < 1e-6, `the flight was cut: ${JSON.stringify(landed)}`);
  await state("turning", "it did not go on after the flight", REST_MS + 4000);
});

test("d: a click on a plane tracks it, and following wins: no turning while it is selected; let go, it turns again", async () => {
  await pointerAway();
  await page.keyboard.press("p");
  await until(async () => (await engineState()).layers.planes === true, "planes did not come on");
  await until(async () => items.size > 50, "no planes reported");
  await goTo(page, 10, 25, 2.5);
  const id = await findLoneObject(page, items, 1, 2.5);
  await mapSettled(page);
  const at = await whereOnScreen(page, items, id);
  await page.mouse.click(at.x, at.y);
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("fleet:select")))?.id === id,
    "the click did not select the plane");
  await pointerAway();
  await state("following", "it was not paused for the plane");
  // Longer than the rest: still paused; the camera keeps the plane in the middle.
  await sleep(REST_MS + 1500);
  assert.equal((await spin()).state, "following");
  const followed = await page.evaluate((id) => {
    const { map, fleet } = window.__maats;
    const here = map.project(fleet.positionOf(id));
    return { dx: here.x - map.getCanvas().clientWidth / 2, dy: here.y - map.getCanvas().clientHeight / 2 };
  }, id);
  assert.ok(Math.hypot(followed.dx, followed.dy) < 30, `the plane is not followed: ${JSON.stringify(followed)}`);
  // Let go (Esc), then after a rest it turns again.
  await page.evaluate(() => window.__maats.bus.emit("fleet:select", null));
  await state("resting", "letting go did not start a rest");
  await state("turning", "it did not go on after letting go", REST_MS + 4000);
  await page.keyboard.press("p");
  await until(async () => (await engineState()).layers.planes === false, "planes did not go off");
});

test("e: the window minimised stops it until the window is seen or used again", async () => {
  // Minimised and back while Spin was off: switched on later, it turns (the old word is not heeded).
  await spinSwitch(false);
  await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
  await spinSwitch(true);
  assert.notEqual((await spin()).state, "hidden", "an old minimise kept it still");
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
  await state("turning", "it was not turning");
  // Staged: the engine's word that the native window was minimised, as net.ts hands it on.
  await page.evaluate(() => window.__maats.bus.emit("window:minimised", { at: performance.now() }));
  assert.equal((await spin()).state, "hidden");
  const hidden = await drift(REST_MS + 1500);
  assert.equal(hidden.lon, 0, "it turned while the window was minimised");
  assert.equal((await spin()).state, "hidden");
  // The window comes back (it gets the focus): after a rest it turns again.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await state("turning", "it did not go on once the window was back", REST_MS + 4000);
});

test("f: when Windows asks for less motion it never turns, and the switch says so", async () => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  try {
    await state("reduced-motion", "less motion did not stop it", 3000);
    const still = await drift(REST_MS + 1000);
    assert.equal(still.lon, 0, "it turned with less motion asked for");
    await openDisplay();
    assert.equal(await text("#settings-spin-said"), "Windows asks for less motion, so the globe stays still.");
    // The switch keeps the choice: on, but still.
    assert.equal(await attr(SWITCH, "aria-checked"), "true");
    await shot(page, FOLDER, "f-less-motion", page.locator("#settings-panel"));
    await closeSettings();
  } finally {
    await page.emulateMedia({ reducedMotion: "no-preference" });
  }
  await pointerAway();
  await state("turning", "it did not go on when less motion was no longer asked for", REST_MS + 4000);
  // Switched off it stops at once and listens to nothing.
  await spinSwitch(false);
  assert.equal((await spin()).state, "off");
  assert.equal((await spin()).listening, false);
  const off = await drift(1500);
  assert.equal(off.lon, 0);
});

test("g: the stars: only on the globe, behind the earth (never over its disc), at their true places", async () => {
  // The flat map: no sky at all.
  await globe(false);
  await goTo(page, 10, 25, 1.6);
  let seen = await sky();
  assert.equal(seen.drawn, false);
  assert.equal(await page.evaluate(() => document.getElementById("sky").hidden), true);
  // The ball, zoomed out: the sky is drawn, first in #map (under the map's canvas and deck.gl's).
  await globe(true);
  await goTo(page, 10, 25, 1.6);
  seen = await sky();
  assert.equal(seen.drawn, true);
  assert.equal(seen.testClock, true);
  assert.equal(seen.ms, Date.parse("2026-12-08T00:00:00Z"));
  // Round the ball at world zoom about a twentieth of the sky is in sight: some tens of stars, never the whole list.
  assert.ok(seen.stars > 30 && seen.stars < 400, `${seen.stars} stars drawn`);
  const order = await page.evaluate(() => {
    const map = document.getElementById("map");
    const sky = document.getElementById("sky");
    const kids = [...map.children];
    const style = getComputedStyle(sky);
    return {
      first: kids[0] === sky, beforeMap: kids.indexOf(sky) < kids.indexOf(map.querySelector(".maplibregl-canvas-container")),
      pointer: style.pointerEvents, hidden: sky.getAttribute("aria-hidden"),
    };
  });
  assert.deepEqual(order, { first: true, beforeMap: true, pointer: "none", hidden: "true" });

  // Pixels: with the sky and without it, the ball's disc is the same to the pixel; round it, stars.
  await pointerAway();
  await mapSettled(page);
  const withSky = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = "hidden"; });
  const without = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = ""; });
  const disc = (await sky()).disc;
  let inside = 0, insideChanged = 0, outsideBright = 0;
  for (let y = 0; y < withSky.height; y++) {
    for (let x = 0; x < withSky.width; x++) {
      const at = 4 * (y * withSky.width + x);
      const away = Math.hypot(x + 0.5 - withSky.width / 2, y + 0.5 - withSky.height / 2);
      const differs = Math.abs(withSky.data[at] - without.data[at]) + Math.abs(withSky.data[at + 1] - without.data[at + 1])
        + Math.abs(withSky.data[at + 2] - without.data[at + 2]) > 6;
      if (away < disc - 2) {
        inside++;
        if (differs) insideChanged++;
      } else if (away > disc + 25 && differs && brightness(withSky.data, at) > 60) {
        outsideBright++;
      }
    }
  }
  assert.ok(inside > 100_000, `the disc has ${inside} pixels`);
  assert.equal(insideChanged, 0, `${insideChanged} pixels of the earth's disc changed with the sky`);
  assert.ok(outsideBright > 40, `only ${outsideBright} star pixels round the ball`);
  // The sky's own canvas (which the map's ball covers): nothing drawn on the disc, but the Moon when it is behind the earth.
  const canvas = await page.evaluate(({ disc, moon }) => {
    const sky = document.getElementById("sky");
    const ratio = sky.width / sky.clientWidth;
    const { data } = sky.getContext("2d").getImageData(0, 0, sky.width, sky.height);
    let inside = 0, painted = 0, outside = 0;
    for (let y = 0; y < sky.height; y++) {
      for (let x = 0; x < sky.width; x++) {
        if (data[4 * (y * sky.width + x) + 3] === 0) continue;
        const cssX = (x + 0.5) / ratio, cssY = (y + 0.5) / ratio;
        if (moon && Math.hypot(cssX - moon.x, cssY - moon.y) <= moon.r + 2) continue;
        if (Math.hypot(cssX - sky.clientWidth / 2, cssY - sky.clientHeight / 2) < disc - 2) painted++;
        else outside++;
      }
    }
    for (let y = 0; y < sky.height; y++) {
      for (let x = 0; x < sky.width; x++) {
        if (Math.hypot((x + 0.5) / ratio - sky.clientWidth / 2, (y + 0.5) / ratio - sky.clientHeight / 2) < disc - 2) inside++;
      }
    }
    return { inside, painted, outside };
  }, { disc, moon: (await sky()).moon });
  assert.ok(canvas.inside > 100_000 && canvas.outside > 40, JSON.stringify(canvas));
  assert.equal(canvas.painted, 0, `${canvas.painted} pixels of the sky drawn on the earth's disc`);
  await shot(page, FOLDER, "g-stars-ops");

  // The disc is MapLibre's ball: the farthest a point of the equator lands from the middle (its own projection), and
  // where the ball's pixels end on the middle row, looking at a point of the equator.
  await goTo(page, 10, 0, 1.6);
  await pointerAway();
  await mapSettled(page);
  const edge = await page.evaluate(() => {
    const { map } = window.__maats;
    const middle = map.getCanvas().clientWidth / 2;
    let far = 0;
    for (let east = 0; east <= 100; east += 0.01) far = Math.max(far, map.project([10 + east, 0]).x - middle);
    return far;
  });
  const ballDisc = (await sky()).disc;
  assert.ok(Math.abs(edge - ballDisc) < 1, `the sky's disc is ${ballDisc} pixels, MapLibre's ball ${edge}`);
  await page.evaluate(() => { document.getElementById("sky").style.visibility = "hidden"; });
  const bare = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = ""; });
  const row = Math.floor(bare.height / 2);
  // From well inside the ball outward: its edge is the sharpest step down in brightness (the sea to the air's faint glow).
  let ballEnds = 0, step = 0;
  for (let x = Math.floor(bare.width / 2 + ballDisc - 40); x < bare.width / 2 + ballDisc + 40; x++) {
    const down = brightness(bare.data, 4 * (row * bare.width + x - 1)) - brightness(bare.data, 4 * (row * bare.width + x));
    if (down > step) [ballEnds, step] = [x, down];
  }
  console.log(`the ball's edge on the middle row: ${ballEnds - bare.width / 2} pixels from the middle; the sky's disc ${ballDisc}`);
  assert.ok(Math.abs(ballEnds - bare.width / 2 - ballDisc) < 2,
    `the ball's pixels end ${ballEnds - bare.width / 2} pixels from the middle, the sky's disc is ${ballDisc}`);

  // Sirius where it truly is: just beside the ball, worked out here on its own.
  const sirius = { ra: 101.287, dec: -16.716 };
  // The view looks through the earth at a point of the sky 22 degrees west of Sirius. Seen through the earth, east
  // and west are the far side's turned round: Sirius stands to the left of the ball.
  const days = (MOMENT - Date.UTC(2000, 0, 1, 12)) / 86400000;
  const subLon = ((sirius.ra - (280.46061837 + 360.98564736629 * days)) % 360 + 540) % 360 - 180;
  const view = { lon: ((subLon + 180 - 22) % 360 + 540) % 360 - 180, lat: -sirius.dec };
  await goTo(page, view.lon, view.lat, 1.6);
  await pointerAway();
  const fov = await page.evaluate(() => window.__maats.map.getVerticalFieldOfView());
  const box = await page.locator("#map").boundingBox();
  const expected = starOnScreen(sirius.ra, sirius.dec, MOMENT, { ...view, width: box.width, height: box.height, fov });
  const picture = await mapPixels();
  let best = { at: null, light: 0 };
  for (let y = Math.round(expected.y) - 8; y <= Math.round(expected.y) + 8; y++) {
    for (let x = Math.round(expected.x) - 8; x <= Math.round(expected.x) + 8; x++) {
      const light = brightness(picture.data, 4 * (y * picture.width + x));
      if (light > best.light) best = { at: [x, y], light };
    }
  }
  assert.ok(expected.x < box.width / 2 - (await sky()).disc && expected.x > 0, `Sirius is expected at ${JSON.stringify(expected)}`);
  assert.ok(best.light > 180, `no bright star near ${JSON.stringify(expected)}: the brightest pixel there is ${JSON.stringify(best)}`);
  assert.ok(Math.hypot(best.at[0] + 0.5 - expected.x, best.at[1] + 0.5 - expected.y) < 4,
    `Sirius is drawn at ${best.at}, expected at ${expected.x.toFixed(1)}, ${expected.y.toFixed(1)}`);
  await shot(page, FOLDER, "g-sirius");

  // Subtle on the light look too, and gone when zoomed in far enough that the ball fills the window.
  await page.click('#toolbar-right button[data-style="light"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === "light", "Light was not drawn");
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
  assert.equal((await sky()).drawn, true);
  await shot(page, FOLDER, "g-stars-light");
  await page.click('#toolbar-right button[data-style="ops"]');
  await goTo(page, 10, 25, 6);
  assert.equal((await sky()).drawn, false);
  assert.equal(await page.evaluate(() => document.getElementById("sky").hidden), true);
});

test("h: the Moon: a grey sphere in its true direction; its card says where it is overhead", async () => {
  // The Moon at the made-up moment: overhead near 25.85 S, 164.67 E. Looking at the equator 90 degrees west of
  // that point, the Moon stands to the east (right) of the ball, below the middle (it is south of the equator).
  await globe(true);
  await goTo(page, 164.67 - 90, 0, 1.6);
  await pointerAway();
  const box = await page.locator("#map").boundingBox();
  const seen = await sky();
  assert.ok(seen.moon, "no Moon drawn");
  assert.equal(seen.moon.clear, true);
  assert.ok(seen.moon.x > box.width / 2 + seen.disc && seen.moon.y > box.height / 2,
    `the Moon is drawn at ${JSON.stringify(seen.moon)}`);
  assert.ok(seen.moon.r > 12 && seen.moon.r < 40, `its radius ${seen.moon.r}`);
  // Where it is overhead, against JPL Horizons (25.88 S, 164.75 E) within 0.4 degree; its true distance.
  assert.ok(Math.abs(seen.moon.lat + 25.88) < 0.4 && Math.abs(seen.moon.lon - 164.75) < 0.4, JSON.stringify(seen.moon));
  assert.ok(seen.moon.km > 356_000 && seen.moon.km < 407_000);
  // Drawn grey: brighter than space round it, its colours nearly equal.
  const picture = await mapPixels();
  const at = 4 * (Math.round(seen.moon.y) * picture.width + Math.round(seen.moon.x));
  const [r, g, b] = picture.data.slice(at, at + 3);
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 20 && Math.max(r, g, b) > 35, `the Moon is not grey: ${r}, ${g}, ${b}`);
  // The card: the pointer onto the Moon.
  await page.mouse.move(box.x + seen.moon.x, box.y + seen.moon.y);
  await until(() => page.isVisible("#hover-card"), "no card over the Moon", 3000);
  assert.equal(await text("#hover-card .card-name"), "The Moon");
  assert.equal(await text("#hover-card .card-kind"), "The Moon is overhead at 25.85 S, 164.67 E");
  assert.match(await text("#hover-card .pairs"), /^Distance ?\d{3},\d00 km$/);
  assert.equal(await text("#hover-card .card-foot"), "Drawn much nearer than it is, so that it fits on the screen");
  await shot(page, FOLDER, "h-moon-card");
  // Off the Moon, the card goes.
  await pointerAway();
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed", 3000);
  // A click shows it too (a tap has no hover).
  await page.mouse.click(box.x + seen.moon.x, box.y + seen.moon.y);
  await until(() => page.isVisible("#hover-card"), "a click on the Moon showed no card", 3000);
  await pointerAway();
  // Behind the ball it cannot be pointed at: looking straight at the point opposite it, it is hidden in the middle.
  await goTo(page, 164.67 - 180, 25.85, 1.6);
  const behind = await sky();
  assert.ok(behind.moon === null || behind.moon.clear === false, JSON.stringify(behind.moon));
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("sky:hover")), null);
  await pointerAway();
});

test("i: the Sun: a pale disc with a soft glow beside the ball when the view looks at the night side; its card", async () => {
  // The Sun at the made-up moment: overhead near 22.69 S, 177.92 E. The view looks through the earth at a point of
  // the sky 20 degrees west of the Sun (the middle of the map on the night side, near midnight): seen through the
  // earth, east and west are turned round, so the Sun stands to the left of the ball, clear of it.
  const sunLat = -22.69, sunLon = 177.92;
  const view = { lon: ((sunLon + 180 - 20) % 360 + 540) % 360 - 180, lat: -sunLat };
  await globe(true);
  await goTo(page, view.lon, view.lat, 1.6);
  await pointerAway();
  await mapSettled(page);
  const box = await page.locator("#map").boundingBox();
  const seen = await sky();
  assert.ok(seen.sun, "no Sun drawn");
  const sun = seen.sun;
  assert.equal(sun.clear, true);
  assert.ok(sun.x > sun.r && sun.x < box.width / 2 - seen.disc - sun.r && sun.y > sun.r && sun.y < box.height - sun.r,
    `the Sun is drawn at ${JSON.stringify(sun)}, the ball's disc ${seen.disc}`);
  // At the Moon's scale it is about 40 earth radii across at 973: about 50 pixels of radius at world zoom.
  assert.ok(sun.r > 35 && sun.r < 65, `its radius ${sun.r}`);
  assert.ok(Math.abs(sun.lat - sunLat) < 0.1 && Math.abs(sun.lon - sunLon) < 0.1, JSON.stringify(sun));
  assert.ok(sun.km > 147_000_000 && sun.km < 147_800_000, `its distance ${sun.km}`);
  // The Moon is then near the Sun in the sky (a day before new moon), so behind the ball here.
  assert.ok(seen.moon === null || seen.moon.clear === false, JSON.stringify(seen.moon));

  // Pixels: bright pale yellow-white in the Sun; a soft glow round it; the ball's disc the same with and without it.
  const withSky = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = "hidden"; });
  const without = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = ""; });
  const pixel = (picture, x, y) => {
    const at = 4 * (Math.round(y) * picture.width + Math.round(x));
    return picture.data.slice(at, at + 3);
  };
  for (const [dx, dy] of [[0, 0], [0.5, 0], [-0.5, 0], [0, 0.5], [0, -0.5]]) {
    const [r, g, b] = pixel(withSky, sun.x + dx * sun.r, sun.y + dy * sun.r);
    assert.ok(Math.min(r, g, b) > 195 && r >= g && g >= b && r - b >= 12 && r - b <= 70,
      `the Sun is not a pale yellow-white at ${dx}, ${dy} of its radius: ${r}, ${g}, ${b}`);
  }
  // Its glow, away from the ball: brighter than space without the sky, fainter than the Sun.
  const glowAt = [sun.x - 1.3 * sun.r, sun.y];
  const glow = brightness(pixel(withSky, ...glowAt), 0) - brightness(pixel(without, ...glowAt), 0);
  assert.ok(glow > 8 && glow < 150, `the glow at 1.3 radii adds ${glow} of brightness`);
  const beyond = [sun.x - (3 + 0.2) * sun.r, sun.y];
  const past = brightness(pixel(withSky, ...beyond), 0) - brightness(pixel(without, ...beyond), 0);
  assert.ok(past < 4, `the glow reaches past 3 radii (${past})`);
  let inside = 0, insideChanged = 0;
  for (let y = 0; y < withSky.height; y++) {
    for (let x = 0; x < withSky.width; x++) {
      if (Math.hypot(x + 0.5 - withSky.width / 2, y + 0.5 - withSky.height / 2) >= seen.disc - 2) continue;
      inside++;
      const at = 4 * (y * withSky.width + x);
      if (Math.abs(withSky.data[at] - without.data[at]) + Math.abs(withSky.data[at + 1] - without.data[at + 1])
        + Math.abs(withSky.data[at + 2] - without.data[at + 2]) > 6) insideChanged++;
    }
  }
  assert.ok(inside > 100_000, `the disc has ${inside} pixels`);
  assert.equal(insideChanged, 0, `${insideChanged} pixels of the earth's disc changed with the sky`);
  // The sky's own canvas: nothing of the Sun on the ball's disc (only the Moon may be there, behind the earth).
  const painted = await page.evaluate(({ disc, moon }) => {
    const sky = document.getElementById("sky");
    const ratio = sky.width / sky.clientWidth;
    const { data } = sky.getContext("2d").getImageData(0, 0, sky.width, sky.height);
    let painted = 0;
    for (let y = 0; y < sky.height; y++) {
      for (let x = 0; x < sky.width; x++) {
        if (data[4 * (y * sky.width + x) + 3] === 0) continue;
        const cssX = (x + 0.5) / ratio, cssY = (y + 0.5) / ratio;
        if (moon && Math.hypot(cssX - moon.x, cssY - moon.y) <= moon.r + 2) continue;
        if (Math.hypot(cssX - sky.clientWidth / 2, cssY - sky.clientHeight / 2) < disc - 2) painted++;
      }
    }
    return painted;
  }, { disc: seen.disc, moon: seen.moon });
  assert.equal(painted, 0, `${painted} pixels of the sky drawn on the earth's disc`);
  await shot(page, FOLDER, "i-sun-ops");

  // The card: the pointer onto the Sun.
  await page.mouse.move(box.x + sun.x, box.y + sun.y);
  await until(() => page.isVisible("#hover-card"), "no card over the Sun", 3000);
  assert.equal((await page.evaluate(() => window.__maats.bus.latest("sky:hover")))?.body, "sun");
  assert.equal(await text("#hover-card .card-name"), "The Sun");
  assert.equal(await text("#hover-card .card-kind"), "The Sun is overhead at 22.69 S, 177.92 E");
  assert.match(await text("#hover-card .pairs"), /^Distance ?147\.\d million km$/);
  assert.equal(await text("#hover-card .card-foot"), "Drawn much nearer than it is, at the Moon's scale");
  assert.equal(await page.evaluate(() => document.querySelector("#hover-card .card-head use")?.getAttribute("href")), "#i-sun");
  await shot(page, FOLDER, "i-sun-card");
  // On its glow but off its disc: no card.
  await page.mouse.move(box.x + sun.x - sun.r - 15, box.y + sun.y);
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed off the Sun", 3000);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("sky:hover")), null);
  // A click shows it too (a tap has no hover).
  await pointerAway();
  await page.mouse.click(box.x + sun.x, box.y + sun.y);
  await until(() => page.isVisible("#hover-card"), "a click on the Sun showed no card", 3000);
  assert.equal(await text("#hover-card .card-name"), "The Sun");
  await pointerAway();
  await until(async () => !(await page.isVisible("#hover-card")), "the card stayed", 3000);
  // On the ball's disc, on the Sun's side: the pointer is over the earth, never the Sun's.
  await page.mouse.move(box.x + box.width / 2 - seen.disc + 10, box.y + box.height / 2);
  await sleep(300);
  assert.equal(await page.evaluate(() => window.__maats.bus.latest("sky:hover")), null);
  await pointerAway();

  // On the Light look: the same Sun, its glow weaker.
  await page.click('#toolbar-right button[data-style="light"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === "light", "Light was not drawn");
  await pointerAway();
  await mapSettled(page);
  const light = await sky();
  assert.ok(light.sun && Math.abs(light.sun.x - sun.x) < 1, JSON.stringify(light.sun));
  const lightWith = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = "hidden"; });
  const lightWithout = await mapPixels();
  await page.evaluate(() => { document.getElementById("sky").style.visibility = ""; });
  const lightGlow = brightness(pixel(lightWith, ...glowAt), 0) - brightness(pixel(lightWithout, ...glowAt), 0);
  console.log(`the glow at 1.3 radii adds ${glow} of brightness on Operations, ${lightGlow} on Light`);
  assert.ok(lightGlow > 0 && lightGlow < glow, `the glow on Light adds ${lightGlow}, on Operations ${glow}`);
  await shot(page, FOLDER, "i-sun-light");
  await page.click('#toolbar-right button[data-style="ops"]');
  await until(async () => (await page.evaluate(() => window.__maats.bus.latest("map:look")))?.style === "ops", "Operations was not drawn");

  // Behind the ball: looking straight at the point opposite the Sun, it is in the middle, hidden, not to be pointed at.
  await goTo(page, sunLon - 180, -sunLat, 1.6);
  const behind = await sky();
  assert.ok(behind.sun && behind.sun.clear === false, JSON.stringify(behind.sun));
  // Looking at the day side: the Sun is behind the camera, not drawn.
  await goTo(page, sunLon, sunLat, 1.6);
  assert.equal((await sky()).sun, null);
  // The flat map: no Sun.
  await globe(false);
  await goTo(page, view.lon, view.lat, 1.6);
  const flat = await sky();
  assert.equal(flat.drawn, false);
  assert.equal(flat.sun, null);
  await globe(true);
  assert.deepEqual(errors, []);
});

test("j: while it turns the engine hears of the view only now and then; News and Hazards keep choosing what shows", async () => {
  await spinSwitch(true);
  await globe(true);
  // News and Hazards on (the made-up ones of --source fake): their pins and symbols are chosen for the view.
  await pointerAway();
  await page.keyboard.press("n");
  await until(async () => (await engineState()).layers.news === true, "News did not come on");
  await page.keyboard.press("z");
  await until(async () => (await engineState()).layers.hazards === true, "Hazards did not come on");
  await until(async () => (await page.evaluate(() => window.__maats.hazards.hazards())).length > 0, "no hazards came");
  await until(async () => (await page.evaluate(() => window.__maats.news.pins())).length > 0, "no news came");
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
  await state("turning", "it was not turning");

  // The views the engine hears of: one in 15 seconds at the most while it turns (not two a second).
  await sleep(1000);
  const from = await page.evaluate(() => performance.now());
  const chosen = await page.evaluate(() => ({ news: window.__maats.news.choiceAt(), hazards: window.__maats.hazards.choiceAt() }));
  await sleep(6000);
  assert.equal((await spin()).state, "turning");
  const told = await page.evaluate((from) => window.__views.filter((view) => view.at > from).length, from);
  assert.ok(told <= 1, `the engine was told of ${told} views in 6 seconds of turning`);
  // News and Hazards chose again while it turned (once a second at the most), so the part turning into view gets its own.
  const again = await page.evaluate(() => ({ news: window.__maats.news.choiceAt(), hazards: window.__maats.hazards.choiceAt() }));
  assert.ok(again.news - chosen.news >= 1000 && again.hazards - chosen.hazards >= 1000,
    `not chosen again while it turned: ${JSON.stringify({ chosen, again })}`);

  // Stopped (here: the window minimised): the view where it stopped reaches the engine at once.
  const stoppedAt = await page.evaluate(() => {
    const before = performance.now();
    window.__maats.bus.emit("window:minimised", { at: before });
    return before;
  });
  assert.equal((await spin()).state, "hidden");
  const here = await centre();
  await until(async () => {
    const last = await page.evaluate((after) => window.__views.filter((view) => view.at >= after).at(-1), stoppedAt);
    return last !== undefined && Math.abs(lonStep(last.center[0], here.lon)) < 0.01;
  }, "the view where it stopped did not reach the engine", 3000);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await state("turning", "it did not go on once the window was back", REST_MS + 4000);
  await pointerAway();
  await page.keyboard.press("n");
  await until(async () => (await engineState()).layers.news === false, "News did not go off");
  await page.keyboard.press("z");
  await until(async () => (await engineState()).layers.hazards === false, "Hazards did not go off");
});

test("k: the flat map and back, the page hidden and shown again, and the pointer resting on the map", async () => {
  await goTo(page, 10, 25, 1.6);
  await pointerAway();
  await state("turning", "it was not turning");
  // The flat map: still; the ball again: it turns again.
  await globe(false);
  await state("flat", "it did not stop on the flat map", 3000);
  assert.equal((await drift(1500)).lon, 0, "it turned on the flat map");
  await globe(true);
  await state("turning", "it did not go on back on the ball", REST_MS + 4000);

  // Staged: the page hidden (a stand-in document.hidden and its event), then shown again.
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  try {
    assert.equal((await spin()).state, "hidden");
    assert.equal((await drift(1500)).lon, 0, "it turned while the page was hidden");
  } finally {
    await page.evaluate(() => {
      delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
    });
  }
  await state("turning", "it did not go on once the page was shown", 3000);

  // The pointer onto the map (over space, beside the ball) and left there: a rest, then it turns under the pointer.
  const box = await page.locator("#map").boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
  assert.equal((await spin()).state, "resting");
  await state("turning", "it did not turn under a resting pointer", REST_MS + 4000);
  const moved = await drift(1500);
  assert.ok(moved.lon < -1, `the middle moved ${moved.lon} degrees with the pointer resting on the map`);
  await pointerAway();
  await spinSwitch(false);
  assert.equal((await spin()).listening, false);
});

test("l: the credits name the stars while the globe is drawn; no page error, no policy violation, nothing leaves this PC", async () => {
  await page.click("#credits-button");
  await until(() => page.isVisible("#credits-panel"), "the credits did not open");
  const credits = await text("#credits-panel");
  assert.match(credits, /Stars: HYG Database v4\.4 by Astronexus\. Reduced to the stars of magnitude 4\.9 and brighter/);
  assert.match(credits, /CC BY-SA 4\.0/);
  await page.keyboard.press("Escape");
  await globe(false);
  assert.deepEqual(await page.evaluate(() => window.__policy), []);
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
});
